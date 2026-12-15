import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OpsAuditResult, Prisma } from '@prisma/client';

import { PaymentProviderError } from '../../billing/providers/payment-provider.errors';
import { OPS_AUDIT_ACTIONS } from '../ops.constants';
import { OpsBillingRefundService } from './ops-billing-refund.service';

const NOW = new Date();
const admin = { id: 'op-1', role: 'ops_admin', canViewSensitive: true } as any;

function payment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pay-1',
    userId: 'user-1',
    subscriptionId: 'sub-1',
    provider: 'asaas',
    providerPaymentId: 'pay_abc',
    amount: new Prisma.Decimal('49.9'),
    status: 'paid',
    paidAt: NOW,
    dueAt: NOW,
    refundRequestedAt: null,
    user: { email: 'maria@example.com', name: 'Maria Silva' },
    subscription: { status: 'active' },
    ...overrides,
  };
}

function build(row: ReturnType<typeof payment> | null = payment()) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    payment: {
      findUnique: jest.fn().mockResolvedValue(row),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = { $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)) };
  const audit = {
    newOperationId: () => 'op-id',
    record: jest.fn().mockResolvedValue('audit-1'),
    recordBestEffort: jest.fn().mockResolvedValue(undefined),
  };
  const payments = {
    refundBlockedReason: jest.fn().mockReturnValue(null),
    cancelsSubscription: jest.fn().mockResolvedValue(true),
  };
  const mail = { sendRefundRequested: jest.fn().mockResolvedValue(undefined) };
  const provider = {
    name: 'asaas',
    refundPayment: jest.fn().mockResolvedValue({ id: 'ref-1', status: 'REFUND_REQUESTED' }),
  };
  const service = new OpsBillingRefundService(
    prisma as any,
    audit as any,
    payments as any,
    mail as any,
    provider as any,
  );
  return { service, tx, prisma, audit, payments, mail, provider };
}

describe('OpsBillingRefundService.refund', () => {
  it('pede o estorno total, audita com sucesso e avisa o cliente', async () => {
    const { service, provider, audit, mail, tx } = build();

    const result = await service.refund('pay-1', 'arrependimento', admin);

    expect(provider.refundPayment).toHaveBeenCalledWith({ providerPaymentId: 'pay_abc' });
    // Estorno parcial não existe nesta tela: nunca vai `amount`.
    expect(provider.refundPayment.mock.calls[0][0]).not.toHaveProperty('amount');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        operatorId: 'op-1',
        action: OPS_AUDIT_ACTIONS.paymentRefunded,
        targetId: 'pay-1',
        reason: 'arrependimento',
        result: OpsAuditResult.success,
        afterState: expect.objectContaining({
          amount: '49.90',
          withinRefundWindow: true,
          cancelsSubscription: true,
        }),
      }),
      tx,
    );
    expect(mail.sendRefundRequested).toHaveBeenCalledWith({
      to: 'maria@example.com',
      name: 'Maria Silva',
      amount: '49.90',
      paidAt: NOW,
      cancelsSubscription: true,
    });
    expect(result).toEqual({
      id: 'pay-1',
      outcome: 'requested',
      withinRefundWindow: true,
      cancelsSubscription: true,
      emailSent: true,
      accountDeleted: false,
    });
  });

  it('trava a linha do pagamento antes de decidir', async () => {
    const { service, tx } = build();
    await service.refund('pay-1', 'arrependimento', admin);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(tx.$queryRaw.mock.calls[0])).toContain('FOR UPDATE');
  });

  it('a auditoria não carrega dado pessoal do cliente', async () => {
    const { service, audit } = build();
    await service.refund('pay-1', 'arrependimento', admin);
    const gravado = JSON.stringify(audit.record.mock.calls[0][0]);
    expect(gravado).not.toContain('maria@example.com');
    expect(gravado).not.toContain('Maria Silva');
  });

  it('pagamento inexistente: 404, sem chamar o Asaas', async () => {
    const { service, provider } = build(null);
    await expect(service.refund('x', 'motivo', admin)).rejects.toBeInstanceOf(NotFoundException);
    expect(provider.refundPayment).not.toHaveBeenCalled();
  });

  it('pagamento que não pode ser estornado: 409 com o motivo, sem chamar o Asaas', async () => {
    const { service, provider, payments } = build();
    payments.refundBlockedReason.mockReturnValue('Já estornado.');
    await expect(service.refund('pay-1', 'motivo', admin)).rejects.toThrow(ConflictException);
    expect(provider.refundPayment).not.toHaveBeenCalled();
  });

  it('decide com o pagamento lido sob o lock, onde está o pedido anterior', async () => {
    const pedido = payment({ refundRequestedAt: NOW });
    const { service, payments } = build(pedido);
    await service.refund('pay-1', 'motivo', admin);
    expect(payments.refundBlockedReason).toHaveBeenCalledWith(pedido);
  });

  it('grava quando foi pedido, para ninguém pedir de novo', async () => {
    const { service, tx } = build();
    await service.refund('pay-1', 'motivo', admin);
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: { refundRequestedAt: expect.any(Date), refundConfirmedAt: expect.any(Date) },
    });
  });

  it('fora do prazo de 7 dias é permitido: só informa na auditoria', async () => {
    const velho = new Date(NOW.getTime() - 20 * 86_400_000);
    const { service, provider, audit } = build(payment({ paidAt: velho }));
    const result = await service.refund('pay-1', 'exceção autorizada', admin);

    expect(provider.refundPayment).toHaveBeenCalled();
    expect(result.withinRefundWindow).toBe(false);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        afterState: expect.objectContaining({ withinRefundWindow: false, daysSincePaid: 20 }),
      }),
      expect.anything(),
    );
  });

  describe('falha do Asaas', () => {
    it('recusa (validation): 400, auditada como falha, sem e-mail e sem auditoria de sucesso', async () => {
      const { service, provider, audit, mail } = build();
      provider.refundPayment.mockRejectedValue(new PaymentProviderError('validation', 'recusou'));

      await expect(service.refund('pay-1', 'motivo', admin)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(audit.record).not.toHaveBeenCalled();
      expect(audit.recordBestEffort).toHaveBeenCalledWith(
        expect.objectContaining({
          action: OPS_AUDIT_ACTIONS.paymentRefunded,
          targetId: 'pay-1',
          result: OpsAuditResult.failure,
          reason: expect.stringContaining('validation'),
        }),
      );
      expect(mail.sendRefundRequested).not.toHaveBeenCalled();
    });

    it.each([
      ['timeout', new PaymentProviderError('unavailable', 'timeout')],
      ['resposta ilegível', new TypeError('boom')],
    ])('sem resposta (%s): guarda o pedido em conferência e manda não repetir', async (_n, e) => {
      const { service, provider, tx, audit, mail } = build();
      provider.refundPayment.mockRejectedValue(e);

      const erro = await service.refund('pay-1', 'motivo', admin).catch((x) => x);

      expect(erro).toBeInstanceOf(ServiceUnavailableException);
      expect(erro.message).toContain('Não repita');
      expect(tx.payment.update).toHaveBeenCalledWith({
        where: { id: 'pay-1' },
        data: { refundRequestedAt: expect.any(Date), refundConfirmedAt: null },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ result: OpsAuditResult.failure }),
        tx,
      );
      expect(mail.sendRefundRequested).not.toHaveBeenCalled();
    });

    it('recusa definitiva não marca o pagamento', async () => {
      const { service, provider, tx } = build();
      provider.refundPayment.mockRejectedValue(new PaymentProviderError('validation', 'recusou'));
      await service.refund('pay-1', 'motivo', admin).catch(() => undefined);
      expect(tx.payment.update).not.toHaveBeenCalled();
    });

    it('não repassa a mensagem técnica do Asaas ao operador', async () => {
      const { service, provider } = build();
      provider.refundPayment.mockRejectedValue(
        new PaymentProviderError(
          'validation',
          'Asaas POST /payments/pay_abc/refund falhou (HTTP 400)',
        ),
      );
      const erro = await service.refund('pay-1', 'motivo', admin).catch((e) => e);
      expect(erro.message).not.toContain('/payments/');
    });
  });

  it('conta já excluída: estorna, audita e não tenta avisar ninguém (não é falha)', async () => {
    const { service, provider, audit, mail } = build(payment({ userId: null, user: null }));

    const result = await service.refund('pay-1', 'arrependimento', admin);

    expect(provider.refundPayment).toHaveBeenCalledWith({ providerPaymentId: 'pay_abc' });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ result: OpsAuditResult.success }),
      expect.anything(),
    );
    expect(mail.sendRefundRequested).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      outcome: 'requested',
      emailSent: false,
      accountDeleted: true,
    });
  });

  it('e-mail que não sai não desfaz nem derruba o estorno', async () => {
    const { service, mail, audit } = build();
    mail.sendRefundRequested.mockRejectedValue(new Error('Resend fora do ar'));

    const result = await service.refund('pay-1', 'motivo', admin);

    expect(result.outcome).toBe('requested');
    expect(result.emailSent).toBe(false);
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it('o e-mail não promete cancelamento quando o estorno não cancela a assinatura', async () => {
    const { service, mail, payments } = build();
    payments.cancelsSubscription.mockResolvedValue(false);
    await service.refund('pay-1', 'motivo', admin);
    expect(mail.sendRefundRequested).toHaveBeenCalledWith(
      expect.objectContaining({ cancelsSubscription: false }),
    );
  });

  it('transação com prazo acima do timeout de 10 s do cliente do Asaas', async () => {
    const { service, prisma } = build();
    await service.refund('pay-1', 'motivo', admin);
    expect(prisma.$transaction.mock.calls[0][1].timeout).toBeGreaterThan(10_000);
  });
});
