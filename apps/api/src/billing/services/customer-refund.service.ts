import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { PaymentStatus, Prisma } from '@prisma/client';

import { Db, lockPayment } from '../../common/db';
import { CONTACT_EMAIL } from '../../mail/mail.constants';
import { MailService } from '../../mail/mail.service';
import { PrismaService } from '../../prisma/prisma.service';
import { REFUND_WINDOW_DAYS } from '../billing.constants';
import { PAYMENT_PROVIDER, PaymentProvider } from '../providers/payment-provider.interface';
import { refundBlockedReason } from '../refund-blocked';
import { refundWindowOf } from '../refund-window';
import { SubscriptionAuditService } from './subscription-audit.service';

/**
 * A chamada ao PSP acontece dentro da transação que segura o lock do pagamento
 * (como no estorno do `/ops`): o prazo passa do timeout do cliente HTTP (10 s).
 */
const REFUND_TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

export const REFUND_UNAVAILABLE_MESSAGE =
  'O reembolso automático não está disponível para esta assinatura. ' +
  `Peça por e-mail em ${CONTACT_EMAIL}.`;

export interface CustomerRefund {
  /** Primeira cobrança paga da assinatura: a que o prazo de arrependimento cobre. */
  paymentId: string;
  /** Dias que restam (0 = hoje é o último). */
  daysLeft: number;
  /** O cliente pode pedir pela própria tela. `false` manda pedir por e-mail. */
  automatic: boolean;
  /** Já foi pedido (por aqui ou pelo `/ops`) e o PSP ainda não concluiu. */
  requested: boolean;
}

/**
 * Reembolso pedido pelo próprio cliente, dentro do prazo de arrependimento.
 *
 * **Uma vez por conta.** Quem já teve um reembolso (pedido ou concluído) pede o
 * próximo por e-mail, e um operador decide: sem isso, dava para assinar, usar,
 * pedir o dinheiro de volta e repetir sem ninguém ver.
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
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  /**
   * O reembolso a que a assinatura em vigor dá direito, ou `null` se não há:
   * sem cobrança paga, ou fora do prazo (salvo já pedido, que segue visível até
   * o PSP concluir).
   */
  async stateFor(userId: string, subscriptionId: string): Promise<CustomerRefund | null> {
    const payment = await this.firstPaidPayment(subscriptionId);
    if (!payment) return null;

    const window = refundWindowOf(payment.paidAt);
    const requested = payment.refundRequestedAt !== null;
    if (window.daysSincePaid === null) return null;
    if (!window.withinRefundWindow && !requested) return null;

    return {
      paymentId: payment.id,
      daysLeft: Math.max(0, REFUND_WINDOW_DAYS - window.daysSincePaid),
      requested,
      automatic:
        !requested &&
        refundBlockedReason(payment, this.provider.name) === null &&
        !(await this.alreadyRefunded(userId, this.prisma)),
    };
  }

  /** Pede ao PSP o estorno total e avisa o cliente por e-mail. */
  async request(userId: string, paymentId: string): Promise<void> {
    const mail = await this.prisma.$transaction(async (tx) => {
      await lockPayment(tx, paymentId);

      const payment = await tx.payment.findUnique({
        where: { id: paymentId },
        include: { user: { select: { email: true, name: true } } },
      });
      // Tudo é conferido de novo com o lock: entre a tela e o clique, o `/ops`
      // ou outra aba podem ter pedido o mesmo estorno.
      if (
        !payment ||
        payment.userId !== userId ||
        !payment.subscriptionId ||
        refundBlockedReason(payment, this.provider.name) !== null ||
        !refundWindowOf(payment.paidAt).withinRefundWindow ||
        (await this.alreadyRefunded(userId, tx))
      ) {
        throw new ConflictException(REFUND_UNAVAILABLE_MESSAGE);
      }

      const refund = await this.provider.refundPayment({
        providerPaymentId: payment.providerPaymentId as string,
      });
      await tx.payment.update({
        where: { id: payment.id },
        data: { refundRequestedAt: new Date() },
      });
      await this.audit.record(
        {
          subscriptionId: payment.subscriptionId,
          action: 'refund_requested',
          actor: 'user',
          metadata: {
            paymentId: payment.id,
            amount: payment.amount.toFixed(2),
            providerRefundStatus: refund.status,
          },
        },
        tx,
      );

      return payment.user
        ? {
            to: payment.user.email,
            name: payment.user.name,
            amount: payment.amount.toFixed(2),
            paidAt: payment.paidAt,
          }
        : null;
    }, REFUND_TX_OPTIONS);

    if (!mail) return;
    // Depois do commit e sem relançar: o estorno já foi pedido.
    try {
      await this.mail.sendRefundRequested({ ...mail, cancelsSubscription: true });
    } catch (error) {
      this.logger.warn(
        `Estorno do pagamento ${paymentId} pedido, mas o aviso não saiu: ${(error as Error).message}`,
      );
    }
  }

  private firstPaidPayment(subscriptionId: string) {
    return this.prisma.payment.findFirst({
      where: { subscriptionId, status: PaymentStatus.paid, paidAt: { not: null } },
      orderBy: { paidAt: 'asc' },
    });
  }

  /** A conta já teve um reembolso pedido ou concluído (em qualquer assinatura)? */
  private async alreadyRefunded(userId: string, db: Db): Promise<boolean> {
    const where: Prisma.PaymentWhereInput = {
      userId,
      OR: [
        { refundRequestedAt: { not: null } },
        { status: { in: [PaymentStatus.refunded, PaymentStatus.partially_refunded] } },
      ],
    };
    return (await db.payment.count({ where })) > 0;
  }
}
