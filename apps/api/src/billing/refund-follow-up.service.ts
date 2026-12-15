import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Payment, PaymentStatus } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import {
  PAYMENT_PROVIDER,
  PaymentProvider,
  ProviderPayment,
} from './providers/payment-provider.interface';
import { ChargeSyncService } from './services/charge-sync.service';
import { SubscriptionAuditService } from './services/subscription-audit.service';

/** Pedido mais novo que isto ainda pode estar no meio da chamada ao PSP. */
const MIN_AGE_MS = 5 * 60_000;
/** Sem resposta e sem estorno no PSP depois disto: o pedido não chegou lá. */
const RELEASE_AFTER_MS = 30 * 60_000;
/** Aceito pelo PSP e ainda `paga` depois disto: alguém precisa olhar. */
const STUCK_AFTER_MS = 10 * 24 * 60 * 60_000;
const BATCH_SIZE = 50;

export type FollowUpOutcome = 'applied' | 'confirmed' | 'released' | 'waiting';

/**
 * Acompanha os estornos pedidos (pela tela ou pelo `/ops`) até o PSP dizer o que
 * aconteceu. O webhook é o caminho normal; isto cobre o que ele não cobre:
 *
 * - aviso de estorno concluído que se perdeu (a reconciliação não olha
 *   assinatura já cancelada, e o cliente ficaria com acesso e dinheiro);
 * - pedido sem resposta (timeout) ou interrompido por um reinício: o PSP diz se
 *   o estorno existe; se não existe, a reserva sai e dá para pedir de novo.
 */
@Injectable()
export class RefundFollowUpService {
  private readonly logger = new Logger(RefundFollowUpService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly charges: ChargeSyncService,
    private readonly audit: SubscriptionAuditService,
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
    const summary = { applied: 0, confirmed: 0, released: 0, waiting: 0 };
    const pending = await this.prisma.payment.findMany({
      where: {
        provider: this.provider.name,
        providerPaymentId: { not: null },
        status: PaymentStatus.paid,
        refundRequestedAt: { lt: new Date(now.getTime() - MIN_AGE_MS) },
      },
      // Os menos olhados primeiro: `updatedAt` anda quando algo muda.
      orderBy: { updatedAt: 'asc' },
      take: BATCH_SIZE,
    });

    for (const payment of pending) {
      try {
        summary[await this.follow(payment, now)] += 1;
      } catch (error) {
        this.logger.warn(
          `Estorno do pagamento ${payment.id} não conferido: ${(error as Error).message}`,
        );
      }
    }
    return summary;
  }

  private async follow(payment: Payment, now: Date): Promise<FollowUpOutcome> {
    const remote = await this.provider.getPayment(payment.providerPaymentId as string);

    if (remote.status === 'refunded' || remote.status === 'partially_refunded') {
      await this.apply(payment, remote);
      return 'applied';
    }

    const age = now.getTime() - (payment.refundRequestedAt as Date).getTime();
    if (remote.refundPending) {
      if (payment.refundConfirmedAt) return 'waiting';
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { refundConfirmedAt: now },
      });
      return 'confirmed';
    }

    if (!payment.refundConfirmedAt && remote.status === 'paid' && age > RELEASE_AFTER_MS) {
      return this.release(payment);
    }
    if (age > STUCK_AFTER_MS) {
      this.logger.error(
        `Estorno do pagamento ${payment.id} pedido há mais de 10 dias e o PSP o mostra como ` +
          `${remote.status}. Conferir no painel do PSP.`,
      );
    }
    return 'waiting';
  }

  /** O estorno concluiu e o aviso não chegou: o mesmo efeito que o webhook teria. */
  private async apply(payment: Payment, remote: ProviderPayment): Promise<void> {
    if (!payment.subscriptionId) return;
    const subscription = await this.prisma.subscription.findUnique({
      where: { id: payment.subscriptionId },
      include: { plan: true },
    });
    if (!subscription) return;
    await this.charges.sync(subscription, remote, 'webhook');
    this.logger.warn(
      `Estorno do pagamento ${payment.id} aplicado pelo acompanhamento (o aviso do PSP não chegou).`,
    );
  }

  private async release(payment: Payment): Promise<FollowUpOutcome> {
    // Condicional: se um pedido novo entrou nesse meio-tempo, não é o mesmo.
    const { count } = await this.prisma.payment.updateMany({
      where: {
        id: payment.id,
        refundRequestedAt: payment.refundRequestedAt,
        refundConfirmedAt: null,
      },
      data: { refundRequestedAt: null },
    });
    if (count === 0) return 'waiting';
    this.logger.warn(
      `Estorno do pagamento ${payment.id} não existe no PSP: o pedido foi liberado.`,
    );
    if (payment.subscriptionId) {
      await this.audit.record({
        subscriptionId: payment.subscriptionId,
        action: 'refund_released',
        actor: 'system',
        metadata: { paymentId: payment.id },
      });
    }
    return 'released';
  }
}
