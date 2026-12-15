import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OpsAuditResult } from '@prisma/client';

import { lockPayment } from '../../common/db';
import { PaymentProviderError } from '../../billing/providers/payment-provider.errors';
import {
  PAYMENT_PROVIDER,
  PaymentProvider,
} from '../../billing/providers/payment-provider.interface';
import { refundWindowOf } from '../../billing/refund-window';
import { MailService } from '../../mail/mail.service';
import { PrismaService } from '../../prisma/prisma.service';
import { OpsAuditService } from '../audit/ops-audit.service';
import { CurrentOpsOperator } from '../auth/decorators/current-operator.decorator';
import { OPS_AUDIT_ACTIONS, OPS_AUDIT_TARGETS } from '../ops.constants';
import { OpsBillingPaymentsService } from './ops-billing-payments.service';

export interface RefundResult {
  id: string;
  /** O estorno foi **pedido** ao Asaas. Concluir leva dias; quem muda o status é o webhook. */
  outcome: 'requested';
  withinRefundWindow: boolean | null;
  /** Quando concluir, a assinatura é cancelada. `null` se não dá para dizer. */
  cancelsSubscription: boolean | null;
  /** O aviso ao cliente foi enviado. Falha de envio não desfaz o estorno. */
  emailSent: boolean;
  /** Conta excluída: não há a quem avisar, e isso não é falha. */
  accountDeleted: boolean;
}

/**
 * Prazo da transação. Acima do timeout do cliente HTTP do Asaas (10 s): a
 * chamada ao PSP acontece **dentro** dela, de propósito (ver `refund`).
 */
const REFUND_TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

/**
 * Estorno total de um pagamento, a pedido de um `ops_admin`.
 *
 * **Não muda o status local.** Quem muda é o webhook `PAYMENT_REFUNDED`, pelo
 * mesmo caminho do estorno feito direto no painel do Asaas; até lá o cliente
 * continua com acesso. O estorno ainda pode ser negado, e `refunded` cancela a
 * assinatura sem volta.
 *
 * **Pedido duplicado.** O status local não distingue "estorno pedido" de "pago"
 * (o adapter mantém `paid` em `REFUND_REQUESTED` e `REFUND_IN_PROGRESS`), então a
 * guarda é `payments.refund_requested_at`, a mesma do pedido feito pelo cliente.
 * Checar e depois agir é corrida: dois cliques leem "não existe" e os dois
 * chamam o Asaas. Por isso a checagem, a chamada ao PSP e a gravação rodam
 * numa transação que segura o lock da linha do pagamento; o segundo pedido
 * espera, e quando entra já enxerga o que o primeiro gravou. É uma ação rara de
 * admin: segurar uma conexão por alguns segundos é um preço aceitável.
 *
 * **Sem resposta do PSP** o estorno pode ter sido criado. A marca é gravada sem
 * confirmação, na mesma transação, e o `RefundFollowUpService` descobre o que
 * houve: o cliente vê "em conferência" em vez de um botão para pedir de novo.
 *
 * Só estorno total. O estorno parcial gera `PAYMENT_PARTIALLY_REFUNDED`, que o
 * sistema trata como estorno: ainda não foi verificado o que o Asaas faz com
 * ele, então a tela não o oferece.
 */
@Injectable()
export class OpsBillingRefundService {
  private readonly logger = new Logger(OpsBillingRefundService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: OpsAuditService,
    private readonly payments: OpsBillingPaymentsService,
    private readonly mail: MailService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  async refund(
    paymentId: string,
    reason: string,
    operator: CurrentOpsOperator,
  ): Promise<RefundResult> {
    const operationId = this.audit.newOperationId();

    let done: {
      result: RefundResult;
      mail: { to: string; name: string; amount: string; paidAt: Date | null } | null;
    } | null;
    try {
      done = await this.prisma.$transaction(async (tx) => {
        await lockPayment(tx, paymentId);

        const payment = await tx.payment.findUnique({
          where: { id: paymentId },
          include: {
            user: { select: { email: true, name: true } },
            subscription: { select: { status: true } },
          },
        });
        if (!payment) throw new NotFoundException('Pagamento não encontrado.');

        const blocked = this.payments.refundBlockedReason(payment);
        if (blocked) throw new ConflictException(blocked);

        const window = refundWindowOf(payment.paidAt);
        const cancelsSubscription = await this.payments.cancelsSubscription(payment);

        // `refundBlockedReason` já garantiu que há `providerPaymentId`.
        let providerRefund;
        try {
          providerRefund = await this.provider.refundPayment({
            providerPaymentId: payment.providerPaymentId as string,
          });
        } catch (error) {
          // Recusa definitiva: nada foi criado, e a transação é desfeita.
          if (error instanceof PaymentProviderError && error.kind !== 'unavailable') throw error;
          // Não dá para saber: a marca precisa sobreviver, então nada é lançado aqui.
          await tx.payment.update({
            where: { id: payment.id },
            data: { refundRequestedAt: new Date(), refundConfirmedAt: null },
          });
          await this.audit.record(
            {
              operatorId: operator.id,
              action: OPS_AUDIT_ACTIONS.paymentRefunded,
              targetType: OPS_AUDIT_TARGETS.payment,
              targetId: payment.id,
              reason: `${reason} — sem resposta do Asaas, em conferência`,
              result: OpsAuditResult.failure,
              operationId,
            },
            tx,
          );
          this.logger.warn(
            `Estorno do pagamento ${payment.id} sem resposta do PSP: ${(error as Error).message}`,
          );
          return null;
        }
        await tx.payment.update({
          where: { id: payment.id },
          // Gravado depois da resposta do PSP, na mesma transação: já nasce confirmado.
          data: { refundRequestedAt: new Date(), refundConfirmedAt: new Date() },
        });

        await this.audit.record(
          {
            operatorId: operator.id,
            action: OPS_AUDIT_ACTIONS.paymentRefunded,
            targetType: OPS_AUDIT_TARGETS.payment,
            targetId: payment.id,
            reason,
            result: OpsAuditResult.success,
            operationId,
            beforeState: { status: payment.status },
            afterState: {
              providerRefundStatus: providerRefund.status,
              amount: payment.amount.toFixed(2),
              withinRefundWindow: window.withinRefundWindow,
              daysSincePaid: window.daysSincePaid,
              cancelsSubscription,
            },
          },
          tx,
        );

        return {
          result: {
            id: payment.id,
            outcome: 'requested' as const,
            withinRefundWindow: window.withinRefundWindow,
            cancelsSubscription,
            emailSent: false,
            accountDeleted: payment.user === null,
          },
          // Quem excluiu a conta ainda pode pedir o reembolso dentro dos 7 dias:
          // o estorno vale, só não há e-mail para avisar.
          mail: payment.user
            ? {
                to: payment.user.email,
                name: payment.user.name,
                amount: payment.amount.toFixed(2),
                paidAt: payment.paidAt,
              }
            : null,
        };
      }, REFUND_TX_OPTIONS);
    } catch (error) {
      if (error instanceof PaymentProviderError) {
        await this.audit.recordBestEffort({
          operatorId: operator.id,
          action: OPS_AUDIT_ACTIONS.paymentRefunded,
          targetType: OPS_AUDIT_TARGETS.payment,
          targetId: paymentId,
          reason: `${reason} — falha: ${error.kind}`,
          result: OpsAuditResult.failure,
          operationId,
        });
        throw this.toHttp(error);
      }
      throw error;
    }

    if (done === null) {
      throw new ServiceUnavailableException(
        'O Asaas não respondeu. O pedido ficou em conferência: o sistema verifica em menos ' +
          'de uma hora e pede de novo se o estorno não existir. Não repita.',
      );
    }

    // Depois do commit e sem relançar: o estorno já foi pedido, e um e-mail que
    // não saiu não pode virar "erro" para quem acabou de estornar.
    if (done.mail === null) return done.result;
    try {
      await this.mail.sendRefundRequested({
        ...done.mail,
        cancelsSubscription: done.result.cancelsSubscription === true,
      });
      done.result.emailSent = true;
    } catch (error) {
      this.logger.warn(
        `Estorno ${done.result.id} pedido, mas o aviso ao cliente não saiu: ${(error as Error).message}`,
      );
    }

    return done.result;
  }

  /** O que o operador precisa saber, sem repassar o erro técnico do PSP. */
  private toHttp(error: PaymentProviderError) {
    switch (error.kind) {
      case 'not_found':
        return new NotFoundException('O Asaas não conhece este pagamento.');
      case 'validation':
        return new BadRequestException(
          'O Asaas recusou o estorno (por exemplo, pagamento já estornado ou fora do prazo do cartão). Confira o pagamento no painel do Asaas.',
        );
      default:
        return new BadGatewayException('O Asaas não pôde fazer o estorno.');
    }
  }
}
