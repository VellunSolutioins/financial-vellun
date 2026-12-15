import { ConflictException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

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
    user: { email: 'maria@example.com', name: 'Maria Silva' },
    ...overrides,
  };
}

function build(row: ReturnType<typeof payment> | null = payment(), refundsBefore = 0) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    payment: {
      findUnique: jest.fn().mockResolvedValue(row),
      update: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(refundsBefore),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    payment: {
      findFirst: jest.fn().mockResolvedValue(row),
      count: jest.fn().mockResolvedValue(refundsBefore),
    },
  };
  const audit = { record: jest.fn().mockResolvedValue({}) };
  const mail = { sendRefundRequested: jest.fn().mockResolvedValue(undefined) };
  const provider = {
    name: 'asaas',
    refundPayment: jest.fn().mockResolvedValue({ id: 'ref-1', status: 'REFUND_REQUESTED' }),
  };
  const service = new CustomerRefundService(
    prisma as any,
    audit as any,
    mail as any,
    provider as any,
  );
  return { service, tx, prisma, audit, mail, provider };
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
      where: { subscriptionId: 's1', status: 'paid', paidAt: { not: null } },
      orderBy: { paidAt: 'asc' },
    });
  });

  it('já teve um reembolso na conta: dentro do prazo, mas só por e-mail', async () => {
    const { service, prisma } = build(payment(), 1);
    expect(await service.stateFor('u1', 's1')).toMatchObject({
      automatic: false,
      requested: false,
    });
    expect(prisma.payment.count).toHaveBeenCalledWith({
      where: {
        userId: 'u1',
        OR: [
          { refundRequestedAt: { not: null } },
          { status: { in: ['refunded', 'partially_refunded'] } },
        ],
      },
    });
  });

  it('cobrança de outro PSP não se estorna pela tela', async () => {
    const { service } = build(payment({ provider: 'outro' }));
    expect(await service.stateFor('u1', 's1')).toMatchObject({ automatic: false });
  });

  it('já pedido segue visível mesmo passado o prazo, até o PSP concluir', async () => {
    const { service } = build(payment({ paidAt: daysAgo(12), refundRequestedAt: daysAgo(6) }));
    expect(await service.stateFor('u1', 's1')).toMatchObject({
      requested: true,
      automatic: false,
      daysLeft: 0,
    });
  });
});

describe('CustomerRefundService.request', () => {
  it('pede o estorno total, grava o pedido, registra e avisa o cliente', async () => {
    const { service, provider, tx, audit, mail } = build();

    await service.request('u1', 'pay-1');

    expect(provider.refundPayment).toHaveBeenCalledWith({ providerPaymentId: 'pay_abc' });
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: { refundRequestedAt: expect.any(Date) },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'refund_requested', actor: 'user', subscriptionId: 's1' }),
      tx,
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
    ['já pedido', payment({ refundRequestedAt: new Date() }), 0],
    ['já estornado', payment({ status: 'refunded' }), 0],
    ['fora do prazo', payment({ paidAt: daysAgo(9) }), 0],
    ['conta que já usou o reembolso', payment(), 1],
  ])('pagamento %s: 409 sem chamar o PSP', async (_nome, row, before) => {
    const { service, provider, tx } = build(row, before);
    await expect(service.request('u1', 'pay-1')).rejects.toBeInstanceOf(ConflictException);
    expect(provider.refundPayment).not.toHaveBeenCalled();
    expect(tx.payment.update).not.toHaveBeenCalled();
  });

  it('PSP recusa: nada é gravado e o erro sobe', async () => {
    const { service, provider, tx, mail } = build();
    provider.refundPayment.mockRejectedValue(new Error('recusado'));
    await expect(service.request('u1', 'pay-1')).rejects.toThrow('recusado');
    expect(tx.payment.update).not.toHaveBeenCalled();
    expect(mail.sendRefundRequested).not.toHaveBeenCalled();
  });

  it('e-mail que não sai não desfaz o pedido', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, mail, tx } = build();
    mail.sendRefundRequested.mockRejectedValue(new Error('smtp'));
    await expect(service.request('u1', 'pay-1')).resolves.toBeUndefined();
    expect(tx.payment.update).toHaveBeenCalled();
  });
});
