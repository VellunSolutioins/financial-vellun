import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PaymentStatus, Prisma } from '@prisma/client';

import { REFUND_WINDOW_DAYS } from '../billing/billing.constants';
import { PAYMENT_PROVIDER, PaymentProvider } from '../billing/providers/payment-provider.interface';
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

  /** Evita duas passadas de liberação de clientes ao mesmo tempo no processo. */
  private releasing = false;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  /**
   * Apaga no Asaas o cliente (nome, CPF, e-mail) das contas já excluídas.
   *
   * A exclusão o apaga na hora, **exceto** quando há pagamento dentro do prazo de
   * arrependimento (o estorno é feito nesse cliente) ou quando o Asaas falhou. Esta
   * passada diária fecha os dois casos: pega as assinaturas sem dono que ainda
   * apontam para um cliente, e o apaga quando não há pagamento recente. Dá certo,
   * limpa o vínculo local; falha, tenta de novo amanhã.
   */
  @Cron('0 30 4 * * *')
  async releaseProviderCustomers(
    now: Date = new Date(),
  ): Promise<{ released: number; failed: number }> {
    if (this.releasing) return { released: 0, failed: 0 };
    this.releasing = true;
    try {
      // Um dia a mais que o prazo: não depende de como o dia de calendário é contado.
      const recent = new Date(now.getTime() - (REFUND_WINDOW_DAYS + 1) * 86_400_000);
      const rows = await this.prisma.subscription.findMany({
        where: {
          userId: null,
          provider: this.provider.name,
          providerCustomerId: { not: null },
        },
        select: { providerCustomerId: true },
        distinct: ['providerCustomerId'],
        orderBy: { providerCustomerId: 'asc' },
        take: BATCH,
      });
      let released = 0;
      let failed = 0;
      for (const { providerCustomerId } of rows) {
        if (!providerCustomerId) continue;
        const paidRecently = await this.prisma.payment.count({
          where: {
            status: PaymentStatus.paid,
            paidAt: { gte: recent },
            subscription: { providerCustomerId },
          },
        });
        if (paidRecently > 0) continue;
        try {
          await this.provider.deleteCustomer(providerCustomerId);
          await this.prisma.subscription.updateMany({
            where: { userId: null, providerCustomerId },
            data: { providerCustomerId: null },
          });
          released += 1;
        } catch (error) {
          failed += 1;
          this.logger.warn(
            `Cliente ${providerCustomerId} não removido do PSP (nova tentativa amanhã): ${(error as Error).message}`,
          );
        }
      }
      if (released + failed > 0) {
        this.logger.log(`provider_customers_released ${JSON.stringify({ released, failed })}`);
      }
      return { released, failed };
    } finally {
      this.releasing = false;
    }
  }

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
