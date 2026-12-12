import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { OPS_AUDIT_ACTIONS } from '../ops.constants';
import { OpsBillingPaymentsService } from './ops-billing-payments.service';

const NOW = new Date();

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pay-1',
    userId: 'user-1',
    subscriptionId: 'sub-1',
    provider: 'asaas',
    providerPaymentId: 'pay_abc',
    amount: new Prisma.Decimal('49.9'),
    currency: 'BRL',
    status: 'paid',
    dueAt: NOW,
    paidAt: NOW,
    createdAt: NOW,
    user: { email: 'maria.silva@example.com', name: 'Maria Souza Lima' },
    subscription: { status: 'active', plan: { name: 'Zeloo Mensal' } },
    ...overrides,
  };
}

function build(rows: ReturnType<typeof row>[] = [row()], auditedIds: string[] = []) {
  const prisma = {
    payment: {
      findMany: jest.fn().mockResolvedValue(rows),
      count: jest.fn().mockResolvedValue(rows.length),
    },
    opsAuditLog: {
      findMany: jest.fn().mockResolvedValue(auditedIds.map((targetId) => ({ targetId }))),
    },
  };
  const audit = { recordBestEffort: jest.fn().mockResolvedValue(undefined) };
  const payments = { hasNewerDecisiveCharge: jest.fn().mockResolvedValue(false) };
  const provider = { name: 'asaas' };
  const service = new OpsBillingPaymentsService(
    prisma as any,
    audit as any,
    payments as any,
    provider as any,
  );
  return { service, prisma, audit, payments };
}

const admin = { id: 'op-1', role: 'ops_admin', canViewSensitive: true } as any;
const blind = { id: 'op-2', role: 'ops_admin', canViewSensitive: false } as any;

describe('OpsBillingPaymentsService.search', () => {
  it('exige exatamente um entre e-mail e id do pagamento', async () => {
    const { service } = build();
    await expect(service.search({}, admin)).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.search({ email: 'a@b.com', paymentId: 'pay_abc' }, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('buscar por e-mail exige canViewSensitive, e nem consulta o banco sem ele', async () => {
    const { service, prisma } = build();
    await expect(service.search({ email: 'a@b.com' }, blind)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.payment.findMany).not.toHaveBeenCalled();
  });

  it('com canViewSensitive mostra em claro e grava a auditoria de visualização', async () => {
    const { service, audit } = build();
    const result = await service.search({ email: 'maria.silva@example.com' }, admin);

    expect(result.items[0]).toMatchObject({
      userEmail: 'maria.silva@example.com',
      userName: 'Maria Souza Lima',
    });
    expect(audit.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        action: OPS_AUDIT_ACTIONS.paymentsViewed,
        targetId: 'user-1',
        operatorId: 'op-1',
      }),
    );
  });

  it('sem canViewSensitive, por id do pagamento, mascara nome e e-mail e não audita visualização', async () => {
    const { service, audit } = build();
    const result = await service.search({ paymentId: 'pay_abc' }, blind);

    expect(result.items[0].userEmail).not.toContain('maria.silva');
    expect(result.items[0].userEmail).toMatch(/^m\*+@example\.com$/);
    expect(result.items[0].userName).toBe('Maria S. L.');
    expect(audit.recordBestEffort).not.toHaveBeenCalled();
  });

  it('cobrança de conta excluída aparece sem dono, sem mascarar nem auditar visualização', async () => {
    const { service, audit } = build([row({ userId: null, user: null })]);

    const [item] = (await service.search({ paymentId: 'pay_abc' }, admin)).items;

    expect(item).toMatchObject({
      userId: null,
      userEmail: '(conta excluída)',
      userName: '(conta excluída)',
    });
    // Sem titular, não há dado pessoal a ser visto: nada a auditar.
    expect(audit.recordBestEffort).not.toHaveBeenCalled();
  });

  it('o valor sai com duas casas e o pagamento recente está dentro do prazo', async () => {
    const { service } = build();
    const [item] = (await service.search({ paymentId: 'pay_abc' }, admin)).items;
    expect(item.amount).toBe('49.90');
    expect(item.withinRefundWindow).toBe(true);
    expect(item.refundable).toBe(true);
  });

  it('lista 10 por página por padrão', async () => {
    const { service, prisma } = build();
    await service.search({ paymentId: 'pay_abc' }, admin);
    expect(prisma.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 10, skip: 0 }),
    );
  });

  describe('quem pode ser estornado', () => {
    it.each([
      ['já estornado', { status: 'refunded' }, 'Já estornado.'],
      ['pendente', { status: 'pending' }, 'Só pagamento pago pode ser estornado.'],
      ['sem id no provedor', { providerPaymentId: null }, 'Pagamento sem id no provedor.'],
      ['de outro provedor', { provider: 'outro' }, 'Pagamento de outro provedor.'],
    ])('%s: não', async (_nome, override, motivo) => {
      const { service } = build([row(override)]);
      const [item] = (await service.search({ paymentId: 'x' }, admin)).items;
      expect(item).toMatchObject({
        refundable: false,
        refundBlockedReason: motivo,
        cancelsSubscription: null,
      });
    });

    it('com pedido já feito (auditoria), não: o status local continua "paid"', async () => {
      const { service } = build([row()], ['pay-1']);
      const [item] = (await service.search({ paymentId: 'x' }, admin)).items;
      expect(item).toMatchObject({ refundRequested: true, refundable: false });
    });
  });

  describe('cancelsSubscription', () => {
    it('é verdadeiro quando é a cobrança mais recente da assinatura', async () => {
      const { service, payments } = build();
      const [item] = (await service.search({ paymentId: 'x' }, admin)).items;
      expect(item.cancelsSubscription).toBe(true);
      expect(payments.hasNewerDecisiveCharge).toHaveBeenCalledWith('sub-1', 'pay_abc', NOW);
    });

    it('é falso quando há cobrança mais nova: estornar a antiga não cancela', async () => {
      const { service, payments } = build();
      payments.hasNewerDecisiveCharge.mockResolvedValue(true);
      const [item] = (await service.search({ paymentId: 'x' }, admin)).items;
      expect(item.cancelsSubscription).toBe(false);
    });

    it('é falso quando a assinatura já está cancelada', async () => {
      const { service } = build([
        row({ subscription: { status: 'canceled', plan: { name: 'P' } } }),
      ]);
      const [item] = (await service.search({ paymentId: 'x' }, admin)).items;
      expect(item.cancelsSubscription).toBe(false);
    });

    it('é desconhecido sem assinatura', async () => {
      const { service } = build([row({ subscriptionId: null, subscription: null })]);
      const [item] = (await service.search({ paymentId: 'x' }, admin)).items;
      expect(item.cancelsSubscription).toBeNull();
    });
  });
});
