import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { BILLING_RETENTION_YEARS } from './privacy.constants';

/** Teto de linhas por rodada, para o expurgo não virar uma transação longa. */
const BATCH = 500;

export interface BillingRetentionResult {
  payments: number;
  webhookEvents: number;
  subscriptions: number;
}

/**
 * Fim da guarda do registro de cobrança anônimo (plano 022, D4).
 *
 * Guardar por 5 anos só é verdade se algo apaga depois. **Só toca registro sem
 * dono** (`user_id` nulo, o que a exclusão de conta deixa): a cobrança de quem
 * tem conta ativa nunca é apagada por aqui.
 *
 * O prazo conta do **último evento de cobrança**, não da exclusão da conta.
 *
 * Ordem: pagamentos; depois, das assinaturas sem pagamento e sem atividade no
 * prazo, os eventos de webhook **antes** da assinatura (o vínculo do evento é
 * `SetNull`: apagar a assinatura primeiro o deixaria órfão e sem como achá-lo);
 * por fim a assinatura, que leva as auditorias em cascata.
 */
@Injectable()
export class BillingRetentionService {
  private readonly logger = new Logger(BillingRetentionService.name);
  /** Só protege dentro do processo; duas réplicas podem rodar juntas, e o `deleteMany` é idempotente. */
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async purgeExpired(now: Date = new Date()): Promise<BillingRetentionResult> {
    const none = { payments: 0, webhookEvents: 0, subscriptions: 0 };
    if (this.running) {
      this.logger.warn('Retenção de cobrança anterior ainda em execução; pulando este ciclo');
      return none;
    }
    this.running = true;
    try {
      const cutoff = new Date(now);
      cutoff.setFullYear(cutoff.getFullYear() - BILLING_RETENTION_YEARS);

      const payments = await this.purgePayments(cutoff);
      const { subscriptions, webhookEvents } = await this.purgeSubscriptions(cutoff);
      const result = { payments, webhookEvents, subscriptions };
      if (payments + webhookEvents + subscriptions > 0) {
        this.logger.log(`billing_retention ${JSON.stringify({ cutoff, ...result })}`);
      }
      return result;
    } finally {
      this.running = false;
    }
  }

  /** Nenhuma data do pagamento (pago, falha, vencimento, criação) dentro do prazo. */
  private expiredPayments(cutoff: Date): Prisma.PaymentWhereInput {
    return {
      userId: null,
      createdAt: { lt: cutoff },
      AND: [
        { OR: [{ paidAt: null }, { paidAt: { lt: cutoff } }] },
        { OR: [{ failedAt: null }, { failedAt: { lt: cutoff } }] },
        { OR: [{ dueAt: null }, { dueAt: { lt: cutoff } }] },
      ],
    };
  }

  private async purgePayments(cutoff: Date): Promise<number> {
    let total = 0;
    for (;;) {
      const batch = await this.prisma.payment.findMany({
        where: this.expiredPayments(cutoff),
        select: { id: true },
        take: BATCH,
      });
      if (batch.length === 0) return total;
      // `userId: null` de novo no delete: o que se apaga é o que ainda é anônimo.
      const { count } = await this.prisma.payment.deleteMany({
        where: { id: { in: batch.map((row) => row.id) }, userId: null },
      });
      total += count;
      if (count === 0) return total;
    }
  }

  private async purgeSubscriptions(
    cutoff: Date,
  ): Promise<{ subscriptions: number; webhookEvents: number }> {
    let subscriptions = 0;
    let webhookEvents = 0;
    for (;;) {
      const batch = await this.prisma.subscription.findMany({
        where: {
          userId: null,
          createdAt: { lt: cutoff },
          AND: [
            { OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { lt: cutoff } }] },
            { OR: [{ canceledAt: null }, { canceledAt: { lt: cutoff } }] },
            { OR: [{ lastPaymentFailureAt: null }, { lastPaymentFailureAt: { lt: cutoff } }] },
          ],
          // Ainda com cobrança guardada dentro do prazo: a assinatura espera.
          payments: { none: {} },
        },
        select: { id: true },
        take: BATCH,
      });
      if (batch.length === 0) return { subscriptions, webhookEvents };
      const ids = batch.map((row) => row.id);

      const events = await this.prisma.paymentWebhookEvent.deleteMany({
        where: { subscriptionId: { in: ids } },
      });
      const { count } = await this.prisma.subscription.deleteMany({
        where: { id: { in: ids }, userId: null },
      });
      webhookEvents += events.count;
      subscriptions += count;
      if (count === 0) return { subscriptions, webhookEvents };
    }
  }
}
