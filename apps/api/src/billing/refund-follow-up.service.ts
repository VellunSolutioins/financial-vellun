import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Payment, PaymentStatus, SubscriptionStatus } from '@prisma/client';

import { FINANCIAL_TX_OPTIONS } from '../common/db';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentProviderError } from './providers/payment-provider.errors';
import {
  PAYMENT_PROVIDER,
  PaymentProvider,
  ProviderPayment,
} from './providers/payment-provider.interface';
import { ChargeSyncService } from './services/charge-sync.service';
import { PaymentService, toPaymentStatus } from './services/payment.service';
import { SubscriptionAuditService } from './services/subscription-audit.service';

/** Pedido mais novo que isto ainda pode estar no meio da chamada ao PSP. */
const MIN_AGE_MS = 5 * 60_000;
/** Sem resposta e sem estorno no PSP depois disto: o pedido não chegou lá. */
const RETRY_AFTER_MS = 30 * 60_000;
/** Aceito pelo PSP e ainda sem concluir depois disto: alguém precisa olhar. */
const STUCK_AFTER_MS = 10 * 24 * 60 * 60_000;
const BATCH_SIZE = 50;

export type FollowUpOutcome = 'applied' | 'confirmed' | 'retried' | 'released' | 'waiting';

type PendingRefund = Payment & { user: { email: string; name: string } | null };

/**
 * Acompanha os estornos pedidos (pela tela ou pelo `/ops`) até o PSP dizer o que
 * aconteceu. O webhook é o caminho normal; isto cobre o que ele não cobre:
 *
 * - aviso de estorno concluído que se perdeu (a reconciliação não olha
 *   assinatura já cancelada, e o cliente ficaria com acesso e dinheiro);
 * - pedido sem resposta (timeout) ou interrompido por um reinício: se o PSP tem
 *   o estorno, o pedido é confirmado; se não tem, é feito de novo. Quem pediu
 *   leu que não precisava repetir, então o prazo de arrependimento não é
 *   conferido outra vez;
 * - estorno aceito e depois desfeito pelo PSP: a marca sai e um operador é
 *   avisado pelo log.
 */
@Injectable()
export class RefundFollowUpService {
  private readonly logger = new Logger(RefundFollowUpService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly charges: ChargeSyncService,
    private readonly audit: SubscriptionAuditService,
    private readonly mail: MailService,
    private readonly payments: PaymentService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'billing-refund-follow-up' })
  async handleCron(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.run();
    } finally {
      this.running = false;
    }
  }

  async run(now: Date = new Date()): Promise<Record<FollowUpOutcome, number>> {
    const summary = { applied: 0, confirmed: 0, retried: 0, released: 0, waiting: 0 };
    // Todos, em páginas: um pedido preso não pode tirar a vez dos mais novos.
    let after: string | undefined;
    let page: PendingRefund[];
    do {
      page = await this.prisma.payment.findMany({
        where: {
          provider: this.provider.name,
          providerPaymentId: { not: null },
          status: PaymentStatus.paid,
          refundRequestedAt: { lt: new Date(now.getTime() - MIN_AGE_MS) },
          ...(after ? { id: { gt: after } } : {}),
        },
        include: { user: { select: { email: true, name: true } } },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      });
      for (const payment of page) {
        try {
          summary[await this.follow(payment, now)] += 1;
        } catch (error) {
          this.logger.warn(
            `Estorno do pagamento ${payment.id} não conferido: ${(error as Error).message}`,
          );
        }
      }
      after = page[page.length - 1]?.id;
    } while (page.length === BATCH_SIZE);
    return summary;
  }

  private async follow(payment: PendingRefund, now: Date): Promise<FollowUpOutcome> {
    const remote = await this.provider.getPayment(payment.providerPaymentId as string);

    if (remote.status === 'refunded' || remote.status === 'partially_refunded') {
      await this.apply(payment, remote, now);
      return 'applied';
    }

    const age = now.getTime() - (payment.refundRequestedAt as Date).getTime();
    const stuck = age > STUCK_AFTER_MS;

    if (!remote.refundPending && remote.status === 'paid') {
      if (!payment.refundConfirmedAt) {
        return age > RETRY_AFTER_MS ? this.retry(payment, now) : 'waiting';
      }
      // Aceito, e o PSP o mostra de novo como cobrança paga comum: foi desfeito.
      if (stuck) {
        return this.release(
          payment,
          'refund_released',
          'o PSP aceitou o estorno e depois voltou a mostrar a cobrança como paga',
        );
      }
      return 'waiting';
    }

    if (stuck) {
      this.logger.error(
        `Estorno do pagamento ${payment.id} pedido há mais de 10 dias e o PSP o mostra como ` +
          `${remote.status}. Conferir no painel do PSP.`,
      );
    }
    if (remote.refundPending && !payment.refundConfirmedAt) {
      // Condicional: outra instância pode ter confirmado, e o aviso sai uma vez.
      const { count } = await this.prisma.payment.updateMany({
        where: { id: payment.id, refundConfirmedAt: null },
        data: { refundConfirmedAt: now },
      });
      if (count === 0) return 'waiting';
      await this.notify(payment);
      return 'confirmed';
    }
    return 'waiting';
  }

  /** O estorno concluiu e o aviso não chegou: o mesmo efeito que o webhook teria. */
  private async apply(payment: Payment, remote: ProviderPayment, now: Date): Promise<void> {
    const subscription = payment.subscriptionId
      ? await this.prisma.subscription.findUnique({
          where: { id: payment.subscriptionId },
          include: { plan: true },
        })
      : null;
    if (!subscription) {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: toPaymentStatus(remote.status),
          refundConfirmedAt: payment.refundConfirmedAt ?? now,
        },
      });
      this.logger.warn(`Estorno do pagamento ${payment.id} concluído; não há assinatura local.`);
      return;
    }

    const result = await this.prisma.$transaction(
      (tx) => this.charges.applyInTransaction(tx, subscription.id, remote, 'webhook'),
      FINANCIAL_TX_OPTIONS,
    );
    this.logger.warn(
      `Estorno do pagamento ${payment.id} aplicado pelo acompanhamento (o aviso do PSP não chegou).`,
    );
    try {
      await this.charges.settle(result);
    } catch (error) {
      // O pagamento já saiu daqui como estornado, então nada refaz isto sozinho.
      this.logger.error(
        `Assinatura ${subscription.id} cancelada aqui, mas não no PSP: cancelar lá ` +
          `${result.cancelAtGateway.join(', ')}. ${(error as Error).message}`,
      );
    }
  }

  /** O pedido não chegou ao PSP: fazê-lo de novo. */
  private async retry(payment: PendingRefund, now: Date): Promise<FollowUpOutcome> {
    // Toma o pedido para si antes de chamar o PSP: outra instância não repete, e
    // uma falha sem resposta só é tentada de novo depois de outro intervalo.
    const { count } = await this.prisma.payment.updateMany({
      where: {
        id: payment.id,
        refundRequestedAt: payment.refundRequestedAt,
        refundConfirmedAt: null,
      },
      data: { refundRequestedAt: now },
    });
    if (count === 0) return 'waiting';

    try {
      await this.provider.refundPayment({
        providerPaymentId: payment.providerPaymentId as string,
      });
    } catch (error) {
      if (error instanceof PaymentProviderError && error.kind !== 'unavailable') {
        return this.release(
          { ...payment, refundRequestedAt: now },
          'refund_failed',
          'o PSP recusou o pedido que estava sem resposta; se o reembolso é devido, fazer à mão',
        );
      }
      this.logger.error(
        `Estorno do pagamento ${payment.id} continua sem resposta do PSP: ` +
          (error as Error).message,
      );
      return 'waiting';
    }

    await this.prisma.payment.update({
      where: { id: payment.id },
      data: { refundConfirmedAt: now },
    });
    await this.record(payment, 'refund_requested');
    await this.notify(payment);
    return 'retried';
  }

  /** Tira a marca: o pagamento volta a poder ser estornado, e um operador é avisado. */
  private async release(
    payment: Payment,
    action: 'refund_released' | 'refund_failed',
    why: string,
  ): Promise<FollowUpOutcome> {
    // Condicional: se um pedido novo entrou nesse meio-tempo, não é o mesmo.
    const { count } = await this.prisma.payment.updateMany({
      where: { id: payment.id, refundRequestedAt: payment.refundRequestedAt },
      data: { refundRequestedAt: null, refundConfirmedAt: null },
    });
    if (count === 0) return 'waiting';
    this.logger.error(`Estorno do pagamento ${payment.id} liberado: ${why}.`);
    await this.record(payment, action);
    return 'released';
  }

  private async record(payment: Payment, action: string): Promise<void> {
    if (!payment.subscriptionId) return;
    try {
      await this.audit.record({
        subscriptionId: payment.subscriptionId,
        action,
        actor: 'system',
        metadata: { paymentId: payment.id },
      });
    } catch (error) {
      this.logger.error(
        `Auditoria ${action} da assinatura ${payment.subscriptionId} não gravada: ` +
          (error as Error).message,
      );
    }
  }

  /**
   * Mesma regra do `/ops`: o estorno de uma cobrança antiga, ou de uma
   * assinatura já cancelada, não é o que encerra o acesso.
   */
  private async endsAccess(payment: Payment): Promise<boolean> {
    if (!payment.subscriptionId) return false;
    const subscription = await this.prisma.subscription.findUnique({
      where: { id: payment.subscriptionId },
      select: { status: true },
    });
    if (!subscription || subscription.status === SubscriptionStatus.canceled) return false;
    return !(await this.payments.hasNewerDecisiveCharge(
      payment.subscriptionId,
      payment.providerPaymentId as string,
      payment.dueAt,
    ));
  }

  private async notify(payment: PendingRefund): Promise<void> {
    if (!payment.user) return;
    try {
      const cancelsSubscription = await this.endsAccess(payment);
      await this.mail.sendRefundRequested({
        to: payment.user.email,
        name: payment.user.name,
        amount: payment.amount.toFixed(2),
        paidAt: payment.paidAt,
        cancelsSubscription,
      });
    } catch (error) {
      this.logger.warn(
        `Estorno do pagamento ${payment.id} pedido, mas o aviso não saiu: ${(error as Error).message}`,
      );
    }
  }
}
