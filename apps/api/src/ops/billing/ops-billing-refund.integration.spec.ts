import { randomUUID } from 'crypto';

import { ConflictException, ServiceUnavailableException } from '@nestjs/common';

import { integration, validationDatabaseUrl } from '../../../test/financial-test-env';
import { PaymentProviderError } from '../../billing/providers/payment-provider.errors';
import { RefundFollowUpService } from '../../billing/refund-follow-up.service';
import { ChargeSyncService } from '../../billing/services/charge-sync.service';
import { CustomerRefundService } from '../../billing/services/customer-refund.service';
import { PaymentService } from '../../billing/services/payment.service';
import { SubscriptionAuditService } from '../../billing/services/subscription-audit.service';
import { SubscriptionStateService } from '../../billing/services/subscription-state.service';
import { SubscriptionService } from '../../billing/services/subscription.service';
import { PrismaService } from '../../prisma/prisma.service';
import { OpsAuditService } from '../audit/ops-audit.service';
import { OPS_AUDIT_ACTIONS } from '../ops.constants';
import { OpsBillingPaymentsService } from './ops-billing-payments.service';
import { OpsBillingRefundService } from './ops-billing-refund.service';

/**
 * O que o dublê não prova: que o lock da linha do pagamento serializa de fato
 * dois pedidos de estorno. Com dois cliques ao mesmo tempo, o Asaas tem de ser
 * chamado **uma** vez. O PSP é o único dublê, e é lento de propósito: sem lock,
 * os dois pedidos passariam pela checagem antes de qualquer um gravar a auditoria.
 */
integration('estorno pelo /ops: pedido duplicado (PostgreSQL)', () => {
  let prisma: PrismaService;
  let userId: string;
  let planId: string;
  let operatorId: string;
  const customers: string[] = [];

  const refundPayment = jest.fn();
  const provider = { name: 'asaas', refundPayment };
  const mail = { sendRefundRequested: jest.fn().mockResolvedValue(undefined) };
  const operator = () => ({
    id: operatorId,
    role: 'ops_admin',
    canViewSensitive: true,
  });

  beforeAll(async () => {
    const url = new URL(validationDatabaseUrl!);
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      !url.pathname.endsWith('_validation')
    ) {
      throw new Error('Use a local database with a name ending in _validation');
    }
    prisma = new PrismaService({ datasources: { db: { url: validationDatabaseUrl } } });
    await prisma.$connect();

    userId = (
      await prisma.user.create({
        data: {
          name: 'Cliente do estorno',
          email: `${randomUUID()}@example.test`,
          passwordHash: 'not-a-login',
          profileType: 'individual',
        },
      })
    ).id;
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
    operatorId = (
      await prisma.opsOperator.create({
        data: {
          githubLogin: `op-${randomUUID()}`,
          githubUserId: randomUUID(),
          role: 'ops_admin',
          canViewSensitive: true,
          active: true,
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    // A auditoria é append-only (trigger): fica.
    // Cobrança não sai mais com o usuário (fica sem dono, para a retenção): apagar à mão.
    if (userId) {
      await prisma.payment.deleteMany({ where: { userId } });
      await prisma.subscription.deleteMany({ where: { userId } });
    }
    if (userId) await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.payment.deleteMany({ where: { userId: { in: customers } } });
    await prisma.subscription.deleteMany({ where: { userId: { in: customers } } });
    await prisma.user.deleteMany({ where: { id: { in: customers } } });
    if (planId) await prisma.plan.deleteMany({ where: { id: planId } });
    await prisma.$disconnect();
  });

  beforeEach(() => {
    refundPayment.mockReset();
    mail.sendRefundRequested.mockClear();
  });

  function service() {
    const audit = new OpsAuditService(prisma);
    const payments = new OpsBillingPaymentsService(
      prisma,
      audit,
      new PaymentService(prisma),
      provider as any,
    );
    return new OpsBillingRefundService(prisma, audit, payments, mail as any, provider as any);
  }

  async function paidPayment(ownerId = userId) {
    const subscription = await prisma.subscription.create({
      data: {
        userId: ownerId,
        planId,
        status: 'active',
        provider: 'asaas',
        providerSubscriptionId: `sub_${randomUUID()}`,
      },
    });
    return prisma.payment.create({
      data: {
        userId: ownerId,
        subscriptionId: subscription.id,
        provider: 'asaas',
        providerPaymentId: `pay_${randomUUID()}`,
        amount: '49.90',
        status: 'paid',
        dueAt: new Date(),
        paidAt: new Date(),
      },
    });
  }

  const auditRows = (paymentId: string, result: 'success' | 'failure') =>
    prisma.opsAuditLog.count({
      where: { action: OPS_AUDIT_ACTIONS.paymentRefunded, targetId: paymentId, result },
    });

  it('dois pedidos ao mesmo tempo chamam o Asaas uma vez só', async () => {
    const payment = await paidPayment();
    refundPayment.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ id: 'ref', status: 'REFUND_REQUESTED' }), 400),
        ),
    );

    const [a, b] = await Promise.allSettled([
      service().refund(payment.id, 'cliente desistiu', operator() as any),
      service().refund(payment.id, 'cliente desistiu', operator() as any),
    ]);

    expect(refundPayment).toHaveBeenCalledTimes(1);
    const results = [a, b];
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ConflictException);
    expect(await auditRows(payment.id, 'success')).toBe(1);
    expect(mail.sendRefundRequested).toHaveBeenCalledTimes(1);
  });

  it('não muda o status local: quem muda é o webhook', async () => {
    const payment = await paidPayment();
    refundPayment.mockResolvedValue({ id: 'ref', status: 'REFUND_REQUESTED' });

    await service().refund(payment.id, 'cliente desistiu', operator() as any);

    const after = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.status).toBe('paid');
  });

  it('depois de um pedido com sucesso, o seguinte é recusado sem chamar o Asaas', async () => {
    const payment = await paidPayment();
    refundPayment.mockResolvedValue({ id: 'ref', status: 'REFUND_REQUESTED' });
    await service().refund(payment.id, 'cliente desistiu', operator() as any);

    await expect(service().refund(payment.id, 'de novo', operator() as any)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(refundPayment).toHaveBeenCalledTimes(1);
  });

  it('recusa do Asaas fica na auditoria como falha e não trava uma nova tentativa', async () => {
    const payment = await paidPayment();
    refundPayment.mockRejectedValueOnce(new PaymentProviderError('validation', 'recusou'));
    await expect(
      service().refund(payment.id, 'cliente desistiu', operator() as any),
    ).rejects.toThrow();

    expect(await auditRows(payment.id, 'failure')).toBe(1);
    expect(await auditRows(payment.id, 'success')).toBe(0);
    expect(mail.sendRefundRequested).not.toHaveBeenCalled();

    refundPayment.mockResolvedValueOnce({ id: 'ref', status: 'REFUND_REQUESTED' });
    await service().refund(payment.id, 'tentando de novo', operator() as any);
    expect(await auditRows(payment.id, 'success')).toBe(1);
  });

  it('sem resposta do Asaas: o pedido fica em conferência e não pode ser repetido', async () => {
    const payment = await paidPayment();
    refundPayment.mockRejectedValueOnce(new PaymentProviderError('unavailable', 'sem resposta'));
    await expect(
      service().refund(payment.id, 'cliente desistiu', operator() as any),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    const after = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.refundRequestedAt).not.toBeNull();
    expect(after.refundConfirmedAt).toBeNull();
    expect(await auditRows(payment.id, 'failure')).toBe(1);

    await expect(service().refund(payment.id, 'de novo', operator() as any)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(refundPayment).toHaveBeenCalledTimes(1);
  });

  // O limite é "uma vez por conta": cada caso do cliente usa uma conta nova.
  async function newCustomer() {
    const user = await prisma.user.create({
      data: {
        name: 'Cliente que pede pela tela',
        email: `${randomUUID()}@example.test`,
        passwordHash: 'not-a-login',
        profileType: 'individual',
      },
    });
    customers.push(user.id);
    return user.id;
  }

  const customerService = () =>
    new CustomerRefundService(
      prisma,
      new SubscriptionAuditService(prisma),
      mail as any,
      new PaymentService(prisma),
      provider as any,
    );

  // A ordem é forçada: o segundo só começa quando o primeiro já está no PSP.
  it.each(['cliente', 'operador'] as const)(
    'cliente e operador ao mesmo tempo (%s chega antes) chamam o Asaas uma vez só',
    async (first) => {
      const owner = await newCustomer();
      const payment = await paidPayment(owner);
      const pspCalled = new Promise<void>((called) => {
        refundPayment.mockImplementation(() => {
          called();
          return new Promise((resolve) =>
            setTimeout(() => resolve({ id: 'ref', status: 'REFUND_REQUESTED' }), 400),
          );
        });
      });
      const actions = {
        cliente: () => customerService().request(owner, payment.id),
        operador: () => service().refund(payment.id, 'cliente desistiu', operator() as any),
      };

      const leading = actions[first]();
      await pspCalled;
      const second = first === 'cliente' ? 'operador' : 'cliente';
      const [won, lost] = await Promise.allSettled([leading, actions[second]()]);

      expect(refundPayment).toHaveBeenCalledTimes(1);
      expect(won.status).toBe('fulfilled');
      // O operador que chega depois recebe 409; o cliente não vê erro, porque o
      // reembolso que ele quer já está pedido.
      if (second === 'operador') {
        expect((lost as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);
      } else {
        expect(lost.status).toBe('fulfilled');
      }
      const after = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(after.refundRequestedAt).not.toBeNull();
      expect(after.status).toBe('paid');
    },
  );

  it('depois do reembolso do cliente, a conta só pede o próximo por e-mail', async () => {
    const owner = await newCustomer();
    const first = await paidPayment(owner);
    refundPayment.mockResolvedValue({ id: 'ref', status: 'REFUND_REQUESTED' });
    await customerService().request(owner, first.id);

    const second = await paidPayment(owner);
    await expect(customerService().request(owner, second.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(refundPayment).toHaveBeenCalledTimes(1);
    expect(await customerService().stateFor(owner, second.subscriptionId!)).toMatchObject({
      automatic: false,
    });
  });

  it('estorno concluído sem aviso do PSP: o acompanhamento cancela a assinatura', async () => {
    const owner = await newCustomer();
    const payment = await paidPayment(owner);
    refundPayment.mockResolvedValue({ id: 'ref', status: 'REFUND_REQUESTED' });
    await customerService().request(owner, payment.id);
    // O PSP concluiu, e o webhook nunca chegou.
    const cancelSubscription = jest.fn().mockResolvedValue(undefined);
    const psp = {
      ...provider,
      cancelSubscription,
      getPayment: jest.fn(async (id: string) =>
        id === payment.providerPaymentId
          ? {
              id,
              status: 'refunded' as const,
              amount: '49.90',
              currency: 'BRL',
              dueAt: payment.dueAt,
              paidAt: payment.paidAt,
              providerSubscriptionId: null,
              providerCustomerId: null,
              providerCheckoutId: null,
            }
          : Promise.reject(new Error('fora deste teste')),
      ),
    };
    const audit = new SubscriptionAuditService(prisma);
    const state = new SubscriptionStateService();
    const charges = new ChargeSyncService(
      psp as any,
      prisma,
      new SubscriptionService(prisma, state, audit),
      state,
      new PaymentService(prisma),
    );
    const followUp = new RefundFollowUpService(
      prisma,
      charges,
      audit,
      {} as any,
      new PaymentService(prisma),
      psp as any,
    );

    await followUp.run(new Date(Date.now() + 6 * 60_000));

    const after = await prisma.payment.findUniqueOrThrow({
      where: { id: payment.id },
      include: { subscription: true },
    });
    expect(after.status).toBe('refunded');
    expect(after.subscription!.status).toBe('canceled');
    expect(cancelSubscription).toHaveBeenCalledWith({
      providerSubscriptionId: after.subscription!.providerSubscriptionId,
    });
  });
});
