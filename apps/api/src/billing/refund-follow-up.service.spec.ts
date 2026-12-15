import { Logger } from '@nestjs/common';

import { PaymentProviderError } from './providers/payment-provider.errors';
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
    amount: { toFixed: () => '29.90' },
    paidAt: new Date('2026-12-10T12:00:00Z'),
    user: { email: 'maria@example.com', name: 'Maria Silva' },
    ...overrides,
  };
}

function build(row: ReturnType<typeof payment>, remote: Record<string, unknown>) {
  const prisma = {
    $transaction: jest.fn((fn: (tx: object) => unknown) => fn({})),
    payment: {
      findMany: jest.fn().mockResolvedValue([row]),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    subscription: { findUnique: jest.fn().mockResolvedValue({ id: 's1', plan: {} }) },
  };
  const charges = {
    applyInTransaction: jest.fn().mockResolvedValue({ cancelAtGateway: ['sub_abc'] }),
    settle: jest.fn().mockResolvedValue(undefined),
  };
  const mail = { sendRefundRequested: jest.fn().mockResolvedValue(undefined) };
  const payments = { hasNewerDecisiveCharge: jest.fn().mockResolvedValue(false) };
  const audit = { record: jest.fn().mockResolvedValue({}) };
  const provider = {
    name: 'asaas',
    getPayment: jest.fn().mockResolvedValue(remote),
    refundPayment: jest.fn().mockResolvedValue({ id: 'ref-1', status: 'REFUND_REQUESTED' }),
  };
  const service = new RefundFollowUpService(
    prisma as any,
    charges as any,
    audit as any,
    mail as any,
    payments as any,
    provider as any,
  );
  return { service, prisma, charges, audit, mail, payments, provider };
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
      expect(charges.applyInTransaction).toHaveBeenCalledWith(
        {},
        's1',
        { status, id: 'pay_abc' },
        'webhook',
      );
      expect(charges.settle).toHaveBeenCalledWith({ cancelAtGateway: ['sub_abc'] });
    },
  );

  it('estorno em andamento no PSP: confirma o pedido que estava sem resposta e avisa', async () => {
    const { service, prisma, mail } = build(payment(), { status: 'paid', refundPending: true });
    expect(await service.run(NOW)).toMatchObject({ confirmed: 1 });
    expect(prisma.payment.updateMany).toHaveBeenCalledWith({
      where: { id: 'pay-1', refundConfirmedAt: null },
      data: { refundConfirmedAt: NOW },
    });
    expect(mail.sendRefundRequested).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'maria@example.com', cancelsSubscription: true }),
    );
  });

  it('já confirmado por outra instância: não avisa de novo', async () => {
    const { service, prisma, mail } = build(payment(), { status: 'paid', refundPending: true });
    prisma.payment.updateMany.mockResolvedValue({ count: 0 });
    expect(await service.run(NOW)).toMatchObject({ waiting: 1 });
    expect(mail.sendRefundRequested).not.toHaveBeenCalled();
  });

  it('cobrança antiga (há outra mais nova): o aviso não diz que o acesso termina', async () => {
    const { service, payments, mail } = build(payment(), { status: 'paid', refundPending: true });
    payments.hasNewerDecisiveCharge.mockResolvedValue(true);
    await service.run(NOW);
    expect(mail.sendRefundRequested).toHaveBeenCalledWith(
      expect.objectContaining({ cancelsSubscription: false }),
    );
  });

  it('PSP não cancela a assinatura depois do estorno: o log diz qual cancelar à mão', async () => {
    const { service, charges } = build(payment(), { status: 'refunded', id: 'pay_abc' });
    charges.settle.mockRejectedValue(new Error('500'));
    expect(await service.run(NOW)).toMatchObject({ applied: 1 });
    expect(Logger.prototype.error).toHaveBeenCalledWith(expect.stringContaining('sub_abc'));
  });

  it('estorno concluído sem assinatura local: grava no pagamento e sai da fila', async () => {
    const { service, prisma, charges } = build(payment({ subscriptionId: null }), {
      status: 'refunded',
    });
    expect(await service.run(NOW)).toMatchObject({ applied: 1 });
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: { status: 'refunded', refundConfirmedAt: NOW },
    });
    expect(charges.applyInTransaction).not.toHaveBeenCalled();
  });

  it('sem resposta e sem estorno no PSP depois de 30 min: pede de novo e avisa', async () => {
    const row = payment();
    const { service, prisma, provider, mail, audit } = build(row, { status: 'paid' });
    expect(await service.run(NOW)).toMatchObject({ retried: 1 });
    // O pedido é tomado antes da chamada: outra instância não repete.
    expect(prisma.payment.updateMany).toHaveBeenCalledWith({
      where: { id: 'pay-1', refundRequestedAt: row.refundRequestedAt, refundConfirmedAt: null },
      data: { refundRequestedAt: NOW },
    });
    expect(provider.refundPayment).toHaveBeenCalledWith({ providerPaymentId: 'pay_abc' });
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: { refundConfirmedAt: NOW },
    });
    expect(mail.sendRefundRequested).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'maria@example.com', amount: '29.90' }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'refund_requested', actor: 'system' }),
    );
  });

  it('pedido já tomado por outra instância: o PSP não é chamado', async () => {
    const { service, prisma, provider } = build(payment(), { status: 'paid' });
    prisma.payment.updateMany.mockResolvedValue({ count: 0 });
    expect(await service.run(NOW)).toMatchObject({ waiting: 1 });
    expect(provider.refundPayment).not.toHaveBeenCalled();
  });

  it('nova tentativa recusada: libera, registra e avisa o operador pelo log', async () => {
    const { service, prisma, provider, audit, mail } = build(payment(), { status: 'paid' });
    provider.refundPayment.mockRejectedValue(new PaymentProviderError('validation', 'não'));
    expect(await service.run(NOW)).toMatchObject({ released: 1 });
    expect(prisma.payment.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'pay-1', refundRequestedAt: NOW },
      data: { refundRequestedAt: null, refundConfirmedAt: null },
    });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'refund_failed' }));
    expect(Logger.prototype.error).toHaveBeenCalled();
    expect(mail.sendRefundRequested).not.toHaveBeenCalled();
  });

  it('nova tentativa sem resposta: a reserva fica', async () => {
    const { service, prisma, provider } = build(payment(), { status: 'paid' });
    provider.refundPayment.mockRejectedValue(new PaymentProviderError('unavailable', 'timeout'));
    expect(await service.run(NOW)).toMatchObject({ waiting: 1 });
    expect(prisma.payment.updateMany).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['sem resposta há menos de 30 min', { refundRequestedAt: minutesAgo(20) }],
    ['aceito há menos de 10 dias', { refundConfirmedAt: minutesAgo(59) }],
  ])('pedido %s só espera', async (_nome, override) => {
    const { service, prisma, provider } = build(payment(override), { status: 'paid' });
    expect(await service.run(NOW)).toMatchObject({ waiting: 1 });
    expect(prisma.payment.updateMany).not.toHaveBeenCalled();
    expect(provider.refundPayment).not.toHaveBeenCalled();
  });

  it('aceito há mais de 10 dias e a cobrança voltou a paga: foi desfeito, libera', async () => {
    const old = minutesAgo(11 * 24 * 60);
    const { service, audit } = build(payment({ refundRequestedAt: old, refundConfirmedAt: old }), {
      status: 'paid',
    });
    expect(await service.run(NOW)).toMatchObject({ released: 1 });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'refund_released' }),
    );
  });

  it('em andamento no PSP há mais de 10 dias: registra erro e não libera', async () => {
    const old = minutesAgo(11 * 24 * 60);
    const { service, prisma } = build(payment({ refundRequestedAt: old, refundConfirmedAt: old }), {
      status: 'paid',
      refundPending: true,
    });
    expect(await service.run(NOW)).toMatchObject({ waiting: 1 });
    expect(Logger.prototype.error).toHaveBeenCalled();
    expect(prisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it('percorre todas as páginas: um pedido preso não tira a vez dos outros', async () => {
    const { service, prisma } = build(payment(), { status: 'paid', refundPending: true });
    const first = Array.from({ length: 50 }, (_, i) => payment({ id: `pay-${i + 100}` }));
    prisma.payment.findMany.mockResolvedValueOnce(first).mockResolvedValueOnce([payment()]);
    expect(await service.run(NOW)).toMatchObject({ confirmed: 51 });
    expect(prisma.payment.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { gt: 'pay-149' } }) }),
    );
  });

  it('assinatura já cancelada: o aviso não diz que o acesso vai terminar', async () => {
    const { service, prisma, mail } = build(payment(), { status: 'paid', refundPending: true });
    prisma.subscription.findUnique.mockResolvedValue({ status: 'canceled' });
    await service.run(NOW);
    expect(mail.sendRefundRequested).toHaveBeenCalledWith(
      expect.objectContaining({ cancelsSubscription: false }),
    );
  });

  it('PSP fora do ar: nada muda, e o próximo ciclo tenta de novo', async () => {
    const { service, provider, prisma, charges } = build(payment(), { status: 'paid' });
    provider.getPayment.mockRejectedValue(new Error('timeout'));
    await expect(service.run(NOW)).resolves.toMatchObject({ released: 0, applied: 0 });
    expect(prisma.payment.updateMany).not.toHaveBeenCalled();
    expect(charges.applyInTransaction).not.toHaveBeenCalled();
  });
});
