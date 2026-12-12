import { randomUUID } from 'crypto';

import { FinancialEnv, createFinancialEnv, integration } from '../../test/financial-test-env';
import { BillingRetentionService } from './billing-retention.service';
import { BILLING_RETENTION_YEARS } from './privacy.constants';

const PROVIDER = 'teste-retencao';
const DAY = 86_400_000;

/**
 * O que importa no expurgo: ele apaga o que passou do prazo **e só isso**, e
 * nunca encosta em cobrança de quem tem conta. Relógio falso: `now` é argumento.
 */
integration('retenção da cobrança (PostgreSQL)', () => {
  let env: FinancialEnv;
  let prisma: FinancialEnv['prisma'];
  let planId: string;
  let service: BillingRetentionService;
  const deleteCustomer = jest.fn();
  const now = new Date('2031-06-15T12:00:00.000Z');

  /** Data `years` anos e `days` dias antes de `now`, contando como o serviço (por calendário). */
  function ago(years: number, days = 0, months = 0): Date {
    const date = new Date(now);
    date.setFullYear(date.getFullYear() - years);
    date.setMonth(date.getMonth() - months);
    return new Date(date.getTime() - days * DAY);
  }

  beforeAll(async () => {
    env = await createFinancialEnv();
    prisma = env.prisma;
    service = new BillingRetentionService(prisma, { name: PROVIDER, deleteCustomer } as any);
    planId = (
      await prisma.plan.create({
        data: {
          code: `teste-${randomUUID()}`,
          name: 'Plano de teste',
          price: '49.90',
          interval: 'monthly',
          isActive: false,
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (!env) return;
    await prisma.paymentWebhookEvent.deleteMany({ where: { provider: PROVIDER } });
    await prisma.payment.deleteMany({ where: { provider: PROVIDER } });
    await prisma.subscription.deleteMany({ where: { planId } });
    await prisma.plan.deleteMany({ where: { id: planId } });
    await env.close();
  });

  async function subscription(userId: string | null, createdAt: Date, extra = {}) {
    return prisma.subscription.create({
      data: {
        userId,
        planId,
        status: 'canceled',
        provider: PROVIDER,
        providerCustomerId: `cus_${randomUUID()}`,
        providerSubscriptionId: `sub_${randomUUID()}`,
        createdAt,
        ...extra,
      },
    });
  }

  async function payment(
    subscriptionId: string,
    userId: string | null,
    at: Date,
    extra: Record<string, unknown> = {},
  ) {
    return prisma.payment.create({
      data: {
        userId,
        subscriptionId,
        provider: PROVIDER,
        providerPaymentId: `pay_${randomUUID()}`,
        amount: '49.90',
        status: 'paid',
        dueAt: at,
        paidAt: at,
        createdAt: at,
        ...extra,
      },
    });
  }

  const exists = async (id: string) =>
    (await prisma.payment.count({ where: { id } })) +
    (await prisma.subscription.count({ where: { id } }));

  it('o prazo vem da política: 5 anos', () => {
    expect(BILLING_RETENTION_YEARS).toBe(5);
  });

  it('apaga o pagamento anônimo com mais de 5 anos e guarda o de 4 anos e 11 meses', async () => {
    const sub = await subscription(null, ago(6));
    const expired = await payment(sub.id, null, ago(5, 1));
    const recent = await payment(sub.id, null, ago(4, 0, 11));

    const result = await service.purgeExpired(now);

    expect(result.payments).toBeGreaterThanOrEqual(1);
    expect(await exists(expired.id)).toBe(0);
    expect(await exists(recent.id)).toBe(1);
    // A assinatura ainda tem um pagamento dentro do prazo: espera.
    expect(await exists(sub.id)).toBe(1);
  });

  it('qualquer data dentro do prazo segura o pagamento (pago, falha, vencimento)', async () => {
    const sub = await subscription(null, ago(6));
    const old = ago(5, 30);
    const paidRecently = await payment(sub.id, null, old, { paidAt: ago(1) });
    const failedRecently = await payment(sub.id, null, old, {
      status: 'failed',
      paidAt: null,
      failedAt: ago(2),
    });
    const dueSoon = await payment(sub.id, null, old, { dueAt: ago(0, 10) });

    await service.purgeExpired(now);

    for (const row of [paidRecently, failedRecently, dueSoon]) {
      expect(await exists(row.id)).toBe(1);
    }
  });

  it('nunca apaga cobrança de quem tem conta, por mais velha que seja', async () => {
    const userId = await env.createUser();
    const sub = await subscription(userId, ago(8));
    const old = await payment(sub.id, userId, ago(7));

    await service.purgeExpired(now);

    expect(await exists(old.id)).toBe(1);
    expect(await exists(sub.id)).toBe(1);
  });

  it('assinatura anônima vencida sai junto com os eventos de webhook e as auditorias', async () => {
    const sub = await subscription(null, ago(7), { canceledAt: ago(6) });
    const only = await payment(sub.id, null, ago(6));
    const event = await prisma.paymentWebhookEvent.create({
      data: {
        provider: PROVIDER,
        providerEventId: `evt_${randomUUID()}`,
        eventType: 'PAYMENT_CONFIRMED',
        status: 'processed',
        subscriptionId: sub.id,
        sanitizedPayload: { note: 'x' },
      },
    });
    const audit = await prisma.subscriptionAudit.create({
      data: { subscriptionId: sub.id, action: 'webhook', reason: 'x' },
    });

    const result = await service.purgeExpired(now);

    expect(result.subscriptions).toBeGreaterThanOrEqual(1);
    expect(await exists(only.id)).toBe(0);
    expect(await exists(sub.id)).toBe(0);
    // O evento tem de ter ido ANTES da assinatura: com SetNull ele ficaria órfão.
    expect(await prisma.paymentWebhookEvent.count({ where: { id: event.id } })).toBe(0);
    expect(await prisma.subscriptionAudit.count({ where: { id: audit.id } })).toBe(0);
  });

  it('assinatura anônima com atividade recente espera, mesmo sem pagamento', async () => {
    const stillPaid = await subscription(null, ago(7), { currentPeriodEnd: ago(1) });
    const recentlyCanceled = await subscription(null, ago(7), { canceledAt: ago(0, 20) });
    const recentFailure = await subscription(null, ago(7), { lastPaymentFailureAt: ago(0, 5) });

    await service.purgeExpired(now);

    for (const row of [stillPaid, recentlyCanceled, recentFailure]) {
      expect(await exists(row.id)).toBe(1);
    }
  });

  it('é idempotente e não apaga nada na segunda rodada', async () => {
    const first = await service.purgeExpired(now);
    const second = await service.purgeExpired(now);
    expect(first).toEqual(expect.objectContaining({ payments: expect.any(Number) }));
    expect(second).toEqual({ payments: 0, webhookEvents: 0, subscriptions: 0 });
  });

  it('com o relógio avançado, o que estava dentro do prazo passa a sair', async () => {
    const sub = await subscription(null, ago(5));
    const row = await payment(sub.id, null, ago(4, 0, 11));

    await service.purgeExpired(now);
    expect(await exists(row.id)).toBe(1);

    // Só dois meses: não varre o que outros testes do mesmo banco criaram agora.
    const later = new Date(now);
    later.setMonth(later.getMonth() + 2);
    await service.purgeExpired(later);
    expect(await exists(row.id)).toBe(0);
    expect(await exists(sub.id)).toBe(0);
  });
  describe('clientes do Asaas que ficaram para trás', () => {
    const customerOf = async (id: string) =>
      (await prisma.subscription.findUniqueOrThrow({ where: { id } })).providerCustomerId;

    beforeEach(() => deleteCustomer.mockReset().mockResolvedValue(undefined));

    it('apaga o cliente sem pagamento recente e solta o vínculo', async () => {
      const customer = `cus_${randomUUID()}`;
      const sub = await subscription(null, ago(0, 30), { providerCustomerId: customer });
      await payment(sub.id, null, ago(0, 30));

      const result = await service.releaseProviderCustomers(now);

      expect(result.released).toBeGreaterThanOrEqual(1);
      expect(deleteCustomer).toHaveBeenCalledWith(customer);
      expect(await customerOf(sub.id)).toBeNull();
    });

    it('com pagamento dentro do prazo de reembolso, espera', async () => {
      const customer = `cus_${randomUUID()}`;
      const sub = await subscription(null, ago(0, 30), { providerCustomerId: customer });
      await payment(sub.id, null, ago(0, 3));

      await service.releaseProviderCustomers(now);

      expect(deleteCustomer).not.toHaveBeenCalledWith(customer);
      expect(await customerOf(sub.id)).toBe(customer);
    });

    it('se o Asaas falha, mantém o vínculo para tentar de novo e segue para o próximo', async () => {
      const bad = `cus_${randomUUID()}`;
      const good = `cus_${randomUUID()}`;
      const badSub = await subscription(null, ago(0, 30), { providerCustomerId: bad });
      const goodSub = await subscription(null, ago(0, 30), { providerCustomerId: good });
      deleteCustomer.mockImplementation(async (id: string) => {
        if (id === bad) throw new Error('Asaas fora do ar');
      });

      const result = await service.releaseProviderCustomers(now);

      expect(result.failed).toBeGreaterThanOrEqual(1);
      expect(await customerOf(badSub.id)).toBe(bad);
      expect(await customerOf(goodSub.id)).toBeNull();
    });

    it('nunca mexe no cliente de quem tem conta', async () => {
      const userId = await env.createUser();
      const customer = `cus_${randomUUID()}`;
      const sub = await subscription(userId, ago(0, 30), { providerCustomerId: customer });

      await service.releaseProviderCustomers(now);

      expect(deleteCustomer).not.toHaveBeenCalledWith(customer);
      expect(await customerOf(sub.id)).toBe(customer);
    });
  });
});
