import { Logger } from '@nestjs/common';

import { RefundFollowUpService } from './refund-follow-up.service';

const NOW = new Date('2026-12-15T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

function payment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pay-1',
    subscriptionId: 's1',
    providerPaymentId: 'pay_abc',
    status: 'paid',
    refundRequestedAt: minutesAgo(60),
    refundConfirmedAt: null,
    ...overrides,
  };
}

function build(row: ReturnType<typeof payment>, remote: Record<string, unknown>) {
  const prisma = {
    payment: {
      findMany: jest.fn().mockResolvedValue([row]),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    subscription: { findUnique: jest.fn().mockResolvedValue({ id: 's1', plan: {} }) },
  };
  const charges = { sync: jest.fn().mockResolvedValue('applied') };
  const audit = { record: jest.fn().mockResolvedValue({}) };
  const provider = { name: 'asaas', getPayment: jest.fn().mockResolvedValue(remote) };
  const service = new RefundFollowUpService(
    prisma as any,
    charges as any,
    audit as any,
    provider as any,
  );
  return { service, prisma, charges, audit, provider };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

describe('RefundFollowUpService', () => {
  it('só olha pedidos abertos com idade: a chamada em andamento não é tocada', async () => {
    const { service, prisma } = build(payment(), { status: 'paid' });
    await service.run(NOW);
    expect(prisma.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          provider: 'asaas',
          providerPaymentId: { not: null },
          status: 'paid',
          refundRequestedAt: { lt: minutesAgo(5) },
        },
      }),
    );
  });

  it.each(['refunded', 'partially_refunded'])(
    'PSP já %s e sem aviso: aplica o mesmo efeito do webhook',
    async (status) => {
      const { service, charges } = build(payment(), { status, id: 'pay_abc' });
      expect(await service.run(NOW)).toMatchObject({ applied: 1 });
      expect(charges.sync).toHaveBeenCalledWith(
        { id: 's1', plan: {} },
        { status, id: 'pay_abc' },
        'webhook',
      );
    },
  );

  it('estorno em andamento no PSP: confirma o pedido que estava sem resposta', async () => {
    const { service, prisma } = build(payment(), { status: 'paid', refundPending: true });
    expect(await service.run(NOW)).toMatchObject({ confirmed: 1 });
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: { refundConfirmedAt: NOW },
    });
  });

  it('sem resposta e sem estorno no PSP depois de 30 min: libera e registra', async () => {
    const row = payment();
    const { service, prisma, audit } = build(row, { status: 'paid' });
    expect(await service.run(NOW)).toMatchObject({ released: 1 });
    expect(prisma.payment.updateMany).toHaveBeenCalledWith({
      where: { id: 'pay-1', refundRequestedAt: row.refundRequestedAt, refundConfirmedAt: null },
      data: { refundRequestedAt: null },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'refund_released', actor: 'system' }),
    );
  });

  it.each([
    ['recente (menos de 30 min)', { refundRequestedAt: minutesAgo(20) }],
    ['já aceito pelo PSP', { refundConfirmedAt: minutesAgo(59) }],
  ])('pedido %s não é liberado', async (_nome, override) => {
    const { service, prisma } = build(payment(override), { status: 'paid' });
    expect(await service.run(NOW)).toMatchObject({ waiting: 1 });
    expect(prisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it('PSP fora do ar: nada muda, e o próximo ciclo tenta de novo', async () => {
    const { service, provider, prisma, charges } = build(payment(), { status: 'paid' });
    provider.getPayment.mockRejectedValue(new Error('timeout'));
    await expect(service.run(NOW)).resolves.toMatchObject({ released: 0, applied: 0 });
    expect(prisma.payment.updateMany).not.toHaveBeenCalled();
    expect(charges.sync).not.toHaveBeenCalled();
  });
});
