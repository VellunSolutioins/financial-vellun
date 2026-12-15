import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { PaymentStatus, Prisma } from '@prisma/client';

import { Db, lockPayment } from '../../common/db';
import { CONTACT_EMAIL } from '../../mail/mail.constants';
import { MailService } from '../../mail/mail.service';
import { PrismaService } from '../../prisma/prisma.service';
import { REFUND_WINDOW_DAYS } from '../billing.constants';
import { PaymentProviderError } from '../providers/payment-provider.errors';
import { PAYMENT_PROVIDER, PaymentProvider } from '../providers/payment-provider.interface';
import { refundBlockedReason } from '../refund-blocked';
import { refundWindowOf } from '../refund-window';
import { PaymentService } from './payment.service';
import { SubscriptionAuditService } from './subscription-audit.service';

/** O `/ops` segura o lock do pagamento enquanto o PSP responde (até 10 s): esperar por ele. */
const RESERVE_TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

export const REFUND_UNAVAILABLE_MESSAGE =
  'O reembolso automático não está disponível para esta assinatura. ' +
  `Peça por e-mail em ${CONTACT_EMAIL}.`;

export interface CustomerRefund {
  /** A cobrança do pedido: a pendente ou a que o prazo de arrependimento cobre. */
  paymentId: string;
  /** Dias que restam (0 = hoje é o último). */
  daysLeft: number;
  /** O cliente pode pedir pela própria tela. `false` manda pedir por e-mail. */
  automatic: boolean;
  /** Já foi pedido (por aqui ou pelo `/ops`) e o PSP ainda não concluiu. */
  requested: boolean;
  /** O PSP aceitou o pedido. `false` com `requested`: ainda em conferência. */
  confirmed: boolean;
}

/**
 * Reembolso pedido pelo próprio cliente, dentro do prazo de arrependimento.
 *
 * **Só a primeira cobrança paga da conta, uma vez.** Regularizar um pagamento
 * recusado ou reassinar cria outra assinatura, e a primeira cobrança dela não é
 * uma contratação nova para este fim: esses pedidos vão por e-mail, e um
 * operador decide. Sem isso, uma renovação seria estornada sem ninguém ver.
 *
 * **O pedido é reservado antes de ir ao PSP.** Uma transação curta grava
 * `refund_requested_at` sob o lock do pagamento (a mesma trava do `/ops`), e a
 * chamada acontece fora dela: não prende conexão nem linha enquanto o PSP
 * responde, e não disputa locks com o webhook. Recusa definitiva tira a reserva;
 * sem resposta, ela fica (o estorno pode ter sido criado) até o
 * `RefundFollowUpService` perguntar ao PSP e, se não houver estorno, pedir de novo.
 *
 * **Não muda o status local**, como no `/ops`: quem muda é o webhook do PSP,
 * que também cancela a assinatura e encerra o acesso.
 */
@Injectable()
export class CustomerRefundService {
  private readonly logger = new Logger(CustomerRefundService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: SubscriptionAuditService,
    private readonly mail: MailService,
    private readonly payments: PaymentService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  /**
   * O que há de reembolso na assinatura em vigor: um pedido pendente que vai
   * encerrar o acesso, um direito dentro do prazo, ou `null`.
   */
  async stateFor(userId: string, subscriptionId: string): Promise<CustomerRefund | null> {
    const pending = await this.pendingRefundEndingAccess(subscriptionId);
    if (pending) return pending;

    const payment = await this.firstPaidPayment(subscriptionId);
    // Estornada, em contestação ou já pedida sem encerrar o acesso: não há o que
    // oferecer, e uma cobrança posterior não ocupa o lugar dela.
    if (!payment || payment.status !== PaymentStatus.paid || payment.refundRequestedAt) return null;
    const window = refundWindowOf(payment.paidAt);
    if (!window.withinRefundWindow || window.daysSincePaid === null) return null;

    return {
      paymentId: payment.id,
      daysLeft: Math.max(0, REFUND_WINDOW_DAYS - window.daysSincePaid),
      requested: false,
      confirmed: false,
      automatic:
        refundBlockedReason(payment, this.provider.name) === null &&
        (await this.isFirstChargeNeverRefunded(userId, payment.paidAt!, this.prisma)),
    };
  }

  /** Pede ao PSP o estorno total e avisa o cliente por e-mail. */
  async request(userId: string, paymentId: string): Promise<void> {
    const payment = await this.reserve(userId, paymentId);
    // Já pedido (outra aba, ou o `/ops`): o que o cliente quer já está a caminho.
    if (!payment) return;

    let providerStatus: string;
    try {
      const refund = await this.provider.refundPayment({
        providerPaymentId: payment.providerPaymentId as string,
      });
      providerStatus = refund.status;
    } catch (cause) {
      // Erro que não veio do PSP como recusa (resposta ilegível, por exemplo):
      // não dá para saber se o estorno foi criado.
      const error =
        cause instanceof PaymentProviderError
          ? cause
          : new PaymentProviderError('unavailable', (cause as Error).message, { cause });
      if (error.kind !== 'unavailable') {
        await this.release(payment, error);
      } else {
        await this.record(payment.subscriptionId!, 'refund_unconfirmed', {
          paymentId: payment.id,
          error: error.message,
        });
      }
      throw error;
    }
    await this.confirm(payment.id);

    // Daqui em diante o estorno está pedido: nada abaixo pode virar erro.
    await this.record(payment.subscriptionId!, 'refund_requested', {
      paymentId: payment.id,
      amount: payment.amount.toFixed(2),
      providerRefundStatus: providerStatus,
    });
    if (!payment.user) return;
    try {
      await this.mail.sendRefundRequested({
        to: payment.user.email,
        name: payment.user.name,
        amount: payment.amount.toFixed(2),
        paidAt: payment.paidAt,
        cancelsSubscription: true,
      });
    } catch (error) {
      this.logger.warn(
        `Estorno do pagamento ${paymentId} pedido, mas o aviso não saiu: ${(error as Error).message}`,
      );
    }
  }

  private reserve(userId: string, paymentId: string) {
    return this.prisma.$transaction(async (tx) => {
      await lockPayment(tx, paymentId);

      const payment = await tx.payment.findUnique({
        where: { id: paymentId },
        include: { user: { select: { email: true, name: true } } },
      });
      // Tudo é conferido de novo com o lock: entre a tela e o clique, o `/ops`
      // ou outra aba podem ter pedido o mesmo estorno.
      if (payment?.userId === userId && payment.refundRequestedAt) return null;
      if (
        !payment ||
        payment.userId !== userId ||
        !payment.subscriptionId ||
        !payment.paidAt ||
        refundBlockedReason(payment, this.provider.name) !== null ||
        !refundWindowOf(payment.paidAt).withinRefundWindow ||
        !(await this.isFirstChargeNeverRefunded(userId, payment.paidAt, tx))
      ) {
        throw new ConflictException(REFUND_UNAVAILABLE_MESSAGE);
      }

      await tx.payment.update({
        where: { id: payment.id },
        data: { refundRequestedAt: new Date(), refundConfirmedAt: null },
      });
      return payment;
    }, RESERVE_TX_OPTIONS);
  }

  /** Falhar aqui não desfaz nada: o `RefundFollowUpService` confirma depois. */
  private async confirm(paymentId: string) {
    try {
      await this.prisma.payment.update({
        where: { id: paymentId },
        data: { refundConfirmedAt: new Date() },
      });
    } catch (error) {
      this.logger.warn(
        `Estorno do pagamento ${paymentId} aceito, mas a confirmação não foi gravada: ` +
          (error as Error).message,
      );
    }
  }

  /** O PSP recusou: o pagamento volta a poder ser estornado. */
  private async release(
    payment: { id: string; subscriptionId: string | null },
    error: PaymentProviderError,
  ) {
    try {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { refundRequestedAt: null },
      });
    } catch (releaseError) {
      this.logger.error(
        `Pagamento ${payment.id} ficou marcado como estorno pedido, mas o PSP não aceitou: ` +
          `${(releaseError as Error).message}. Conferir no painel do PSP.`,
      );
    }
    await this.record(payment.subscriptionId!, 'refund_failed', {
      paymentId: payment.id,
      error: error.kind,
    });
  }

  /** Auditoria fora da transação: se falhar, não pode desfazer o que já aconteceu no PSP. */
  private async record(subscriptionId: string, action: string, metadata: Prisma.InputJsonValue) {
    try {
      await this.audit.record({ subscriptionId, action, actor: 'user', metadata });
    } catch (error) {
      this.logger.error(
        `Auditoria ${action} da assinatura ${subscriptionId} não gravada: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Pedido (do cliente ou do `/ops`) ainda não concluído cuja conclusão cancela a
   * assinatura. O estorno de uma cobrança antiga, com outra mais nova decidindo o
   * acesso, não conta: a assinatura segue.
   */
  private async pendingRefundEndingAccess(subscriptionId: string): Promise<CustomerRefund | null> {
    const pending = await this.prisma.payment.findFirst({
      where: { subscriptionId, status: PaymentStatus.paid, refundRequestedAt: { not: null } },
      orderBy: { paidAt: 'desc' },
    });
    if (!pending?.providerPaymentId) return null;
    const superseded = await this.payments.hasNewerDecisiveCharge(
      subscriptionId,
      pending.providerPaymentId,
      pending.dueAt,
    );
    return superseded
      ? null
      : {
          paymentId: pending.id,
          daysLeft: 0,
          automatic: false,
          requested: true,
          confirmed: pending.refundConfirmedAt !== null,
        };
  }

  private firstPaidPayment(subscriptionId: string) {
    return this.prisma.payment.findFirst({
      where: { subscriptionId, paidAt: { not: null } },
      orderBy: { paidAt: 'asc' },
    });
  }

  /** Nenhuma cobrança paga antes desta, e nenhum reembolso (pedido ou concluído) na conta. */
  private async isFirstChargeNeverRefunded(userId: string, paidAt: Date, db: Db) {
    const where: Prisma.PaymentWhereInput = {
      userId,
      OR: [
        { paidAt: { lt: paidAt } },
        { refundRequestedAt: { not: null } },
        { status: { in: [PaymentStatus.refunded, PaymentStatus.partially_refunded] } },
      ],
    };
    return (await db.payment.count({ where })) === 0;
  }
}
