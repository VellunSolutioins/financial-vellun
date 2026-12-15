import { ConflictException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PaymentProviderError } from '../providers/payment-provider.errors';
import { CustomerRefundService } from './customer-refund.service';

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

function payment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pay-1',
    userId: 'u1',
    subscriptionId: 's1',
    provider: 'asaas',
    providerPaymentId: 'pay_abc',
    amount: new Prisma.Decimal('29.9'),
    status: 'paid',
    paidAt: new Date(),
    refundRequestedAt: null,
    refundConfirmedAt: null,
    user: { email: 'maria@example.com', name: 'Maria Silva' },
    ...overrides,
  };
}

interface Setup {
  /** Cobranças que contam contra o reembolso automático (anteriores ou já estornadas). */
  blocking?: number;
  /** Há cobrança mais nova decidindo o acesso. */
  newer?: boolean;
}

function build(
  row: ReturnType<typeof payment> | null = payment(),
  { blocking = 0, newer = false }: Setup = {},
) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    payment: {
      findUnique: jest.fn().mockResolvedValue(row),
      update: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(blocking),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    payment: {
      // Pendente (filtra por `refundRequestedAt`) ou a primeira cobrança que foi paga.
      findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
        where.refundRequestedAt && !row?.refundRequestedAt ? null : row,
      ),
      update: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(blocking),
    },
  };
  const audit = { record: jest.fn().mockResolvedValue({}) };
  const mail = { sendRefundRequested: jest.fn().mockResolvedValue(undefined) };
  const payments = { hasNewerDecisiveCharge: jest.fn().mockResolvedValue(newer) };
  const provider = {
    name: 'asaas',
    refundPayment: jest.fn().mockResolvedValue({ id: 'ref-1', status: 'REFUND_REQUESTED' }),
  };
  const service = new CustomerRefundService(
    prisma as any,
    audit as any,
    mail as any,
    payments as any,
    provider as any,
  );
  return { service, tx, prisma, audit, mail, payments, provider };
}

describe('CustomerRefundService.stateFor', () => {
  it.each([
    [0, 7],
    [3, 4],
    [7, 0],
  ])('pagou há %i dias: restam %i, e pode pedir pela tela', async (ago, left) => {
    const { service } = build(payment({ paidAt: daysAgo(ago) }));
    expect(await service.stateFor('u1', 's1')).toEqual({
      paymentId: 'pay-1',
      daysLeft: left,
      automatic: true,
      requested: false,
      confirmed: false,
    });
  });

  it('depois do 7º dia não há reembolso', async () => {
    const { service } = build(payment({ paidAt: daysAgo(9) }));
    expect(await service.stateFor('u1', 's1')).toBeNull();
  });

  it('sem cobrança paga (ex.: assinatura gratuita) não há reembolso', async () => {
    const { service } = build(null);
    expect(await service.stateFor('u1', 's1')).toBeNull();
  });

  it('olha a primeira cobrança paga da assinatura: renovação não reabre o prazo', async () => {
    const { service, prisma } = build();
    await service.stateFor('u1', 's1');
    expect(prisma.payment.findFirst).toHaveBeenCalledWith({
      where: { subscriptionId: 's1', paidAt: { not: null } },
      orderBy: { paidAt: 'asc' },
    });
  });

  it('conta com cobrança anterior ou reembolso (ex.: regularização): só por e-mail', async () => {
    const row = payment();
    const { service, prisma } = build(row, { blocking: 1 });
    expect(await service.stateFor('u1', 's1')).toMatchObject({
      automatic: false,
      requested: false,
      confirmed: false,
    });
    expect(prisma.payment.count).toHaveBeenCalledWith({
      where: {
        userId: 'u1',
        OR: [
          { paidAt: { lt: row.paidAt } },
          { refundRequestedAt: { not: null } },
          { status: { in: ['refunded', 'partially_refunded'] } },
        ],
      },
    });
  });

  it.each(['chargeback', 'refunded', 'partially_refunded'])(
    'primeira cobrança %s: uma renovação não ocupa o lugar dela',
    async (status) => {
      const { service } = build(payment({ status }));
      expect(await service.stateFor('u1', 's1')).toBeNull();
    },
  );

  it('cobrança de outro PSP não se estorna pela tela', async () => {
    const { service } = build(payment({ provider: 'outro' }));
    expect(await service.stateFor('u1', 's1')).toMatchObject({ automatic: false });
  });

  it('pedido pendente que encerra o acesso aparece mesmo passado o prazo', async () => {
    const { service } = build(payment({ paidAt: daysAgo(12), refundRequestedAt: daysAgo(6) }));
    expect(await service.stateFor('u1', 's1')).toEqual({
      paymentId: 'pay-1',
      daysLeft: 0,
      automatic: false,
      requested: true,
      confirmed: false,
    });
  });

  it('pedido já aceito pelo PSP aparece como confirmado', async () => {
    const { service } = build(
      payment({ refundRequestedAt: daysAgo(1), refundConfirmedAt: daysAgo(1) }),
    );
    expect(await service.stateFor('u1', 's1')).toMatchObject({ requested: true, confirmed: true });
  });

  it('estorno de cobrança antiga, com outra mais nova, não avisa que o acesso vai acabar', async () => {
    const row = payment({ paidAt: daysAgo(90), refundRequestedAt: daysAgo(1) });
    const { service } = build(row, { newer: true });
    expect(await service.stateFor('u1', 's1')).toBeNull();
  });
});

describe('CustomerRefundService.request', () => {
  it('reserva o pedido, chama o PSP fora da transação, registra e avisa', async () => {
    const { service, provider, tx, audit, mail } = build();

    await service.request('u1', 'pay-1');

    expect(provider.refundPayment).toHaveBeenCalledWith({ providerPaymentId: 'pay_abc' });
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: { refundRequestedAt: expect.any(Date), refundConfirmedAt: null },
    });
    expect(tx.payment.update.mock.invocationCallOrder[0]).toBeLessThan(
      provider.refundPayment.mock.invocationCallOrder[0],
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'refund_requested', actor: 'user', subscriptionId: 's1' }),
    );
    expect(mail.sendRefundRequested).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'maria@example.com',
        amount: '29.90',
        cancelsSubscription: true,
      }),
    );
  });

  it.each([
    ['inexistente', null, 0],
    ['de outra conta', payment({ userId: 'u2' }), 0],
    ['já estornado', payment({ status: 'refunded' }), 0],
    ['fora do prazo', payment({ paidAt: daysAgo(9) }), 0],
    ['que não é a primeira cobrança da conta, ou conta já reembolsada', payment(), 1],
  ])('pagamento %s: 409 sem chamar o PSP', async (_nome, row, blocking) => {
    const { service, provider, tx } = build(row, { blocking });
    await expect(service.request('u1', 'pay-1')).rejects.toBeInstanceOf(ConflictException);
    expect(provider.refundPayment).not.toHaveBeenCalled();
    expect(tx.payment.update).not.toHaveBeenCalled();
  });

  it('já pedido (outra aba ou /ops): não é erro e o PSP não é chamado de novo', async () => {
    const { service, provider, tx } = build(payment({ refundRequestedAt: new Date() }));
    await expect(service.request('u1', 'pay-1')).resolves.toBeUndefined();
    expect(provider.refundPayment).not.toHaveBeenCalled();
    expect(tx.payment.update).not.toHaveBeenCalled();
  });

  it('pedido feito em cobrança de outra conta não passa como sucesso', async () => {
    const { service } = build(payment({ userId: 'u2', refundRequestedAt: new Date() }));
    await expect(service.request('u1', 'pay-1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('falha ao soltar a reserva não esconde o erro do PSP', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, provider, prisma } = build();
    provider.refundPayment.mockRejectedValue(new PaymentProviderError('validation', 'recusado'));
    prisma.payment.update.mockRejectedValue(new Error('banco'));
    await expect(service.request('u1', 'pay-1')).rejects.toThrow('recusado');
  });

  it('resposta ilegível do PSP: a reserva fica e o erro sobe como sem resposta', async () => {
    const { service, provider, prisma } = build();
    provider.refundPayment.mockRejectedValue(new TypeError('boom'));
    await expect(service.request('u1', 'pay-1')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(prisma.payment.update).not.toHaveBeenCalled();
  });

  it('PSP aceitou: grava a confirmação', async () => {
    const { service, prisma } = build();
    await service.request('u1', 'pay-1');
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: { refundConfirmedAt: expect.any(Date) },
    });
  });

  it('PSP recusa: a reserva sai, a falha é registrada e o erro sobe', async () => {
    const { service, provider, prisma, audit, mail } = build();
    provider.refundPayment.mockRejectedValue(new PaymentProviderError('validation', 'recusado'));

    await expect(service.request('u1', 'pay-1')).rejects.toThrow('recusado');

    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: { refundRequestedAt: null },
    });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'refund_failed' }));
    expect(mail.sendRefundRequested).not.toHaveBeenCalled();
  });

  it.each([
    ['sem resposta', new PaymentProviderError('unavailable', 'timeout')],
    ['com erro inesperado', new Error('rede')],
  ])('PSP %s: a reserva fica, porque o estorno pode ter sido criado', async (_nome, erro) => {
    const { service, provider, prisma, audit } = build();
    provider.refundPayment.mockRejectedValue(erro);

    await expect(service.request('u1', 'pay-1')).rejects.toThrow();

    expect(prisma.payment.update).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'refund_unconfirmed' }),
    );
  });

  it.each(['mail', 'audit'] as const)(
    'falha em %s depois do PSP não vira erro nem desfaz o pedido',
    async (what) => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const ctx = build();
      (what === 'mail' ? ctx.mail.sendRefundRequested : ctx.audit.record).mockRejectedValue(
        new Error('fora'),
      );
      await expect(ctx.service.request('u1', 'pay-1')).resolves.toBeUndefined();
      expect(ctx.prisma.payment.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: { refundRequestedAt: null } }),
      );
    },
  );
});
