import { randomUUID } from 'crypto';

import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  FinancialEnv,
  createFinancialEnv,
  dayFromToday,
  integration,
  key,
} from '../../test/financial-test-env';
import { PaymentProviderError } from '../billing/providers/payment-provider.errors';
import { ChargeSyncService } from '../billing/services/charge-sync.service';
import { PaymentService } from '../billing/services/payment.service';
import { SubscriptionAuditService } from '../billing/services/subscription-audit.service';
import { SubscriptionStateService } from '../billing/services/subscription-state.service';
import { SubscriptionService } from '../billing/services/subscription.service';
import { hashPhone } from '../ops/failures/ops-failed-messages.service';
import { AccountDeletionService } from './account-deletion.service';

/** CPF com dígitos verificadores corretos, gerado: o repositório não guarda CPF literal. */
function generateCpf(seed: number): string {
  const base = String(seed).padStart(9, '0').slice(0, 9).split('').map(Number);
  const check = (nums: number[]) => {
    const sum = nums.reduce((acc, n, i) => acc + n * (nums.length + 1 - i), 0);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  const d1 = check(base);
  const d2 = check([...base, d1]);
  const digits = [...base, d1, d2].join('');
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

/**
 * O que os dublês não provam: que a exclusão de uma conta **de verdade** passa
 * pelo banco (FKs `NoAction` de cartão, estorno e transferência; o trigger
 * append-only de `user_security_events`) e que **nada com o id do usuário ou
 * o telefone dele sobra**. O PSP é o único dublê.
 */
integration('exclusão de conta (PostgreSQL)', () => {
  let env: FinancialEnv;
  let prisma: FinancialEnv['prisma'];
  let planId: string;

  const cancelSubscription = jest.fn();
  const deleteCustomer = jest.fn();
  const sendAccountDeleted = jest.fn();
  const provider = {
    name: 'asaas',
    cancelSubscription,
    deleteCustomer,
    getSubscription: async () => ({ interval: 'monthly' }),
  };

  beforeAll(async () => {
    env = await createFinancialEnv();
    prisma = env.prisma;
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
    // Cobrança retida (sem dono) não sai com o usuário: limpar o que o teste criou.
    await prisma.paymentWebhookEvent.deleteMany({ where: { provider: 'teste-privacidade' } });
    await prisma.payment.deleteMany({ where: { provider: 'teste-privacidade' } });
    await prisma.subscription.deleteMany({ where: { planId } });
    await prisma.plan.deleteMany({ where: { id: planId } });
    await prisma.whatsappContact.deleteMany({
      where: { phoneNumber: { startsWith: '+5541' }, userId: null },
    });
    await prisma.opsFailedMessage.deleteMany({ where: { sourceQueue: 'q' } });
    await env.close();
  });

  beforeEach(() => {
    cancelSubscription.mockReset().mockResolvedValue(undefined);
    deleteCustomer.mockReset().mockResolvedValue(undefined);
    sendAccountDeleted.mockReset().mockResolvedValue(undefined);
  });

  function service() {
    return new AccountDeletionService(
      prisma,
      new SubscriptionAuditService(prisma),
      { sendAccountDeleted } as any,
      { ...provider, name: 'teste-privacidade' } as any,
    );
  }

  /** Um usuário com um pouco de tudo, inclusive o que mais pode travar uma cascata. */
  async function fullUser(label: string, _unused?: string) {
    // Telefone aleatório: as linhas de WhatsApp sobrevivem à remoção do usuário (SetNull).
    const phoneTail = String(Math.floor(1000 + Math.random() * 9000));
    const rest = String(Math.floor(10000 + Math.random() * 89999));
    const email = `${label}-${randomUUID()}@example.test`;
    const phone = `(41) 99999-${phoneTail}`;
    const e164 = `+5541${rest}${phoneTail}0`.slice(0, 14);
    const cpf = generateCpf(Math.floor(Math.random() * 1e9));
    const userId = await env.createUser();
    await prisma.user.update({
      where: { id: userId },
      data: { email, phone, name: `Fulano ${label}` },
    });
    await prisma.individualProfile.create({ data: { userId, cpf } });

    // Financeiro: cartão com compra, fatura paga, estorno, parcelado, transferência com tarifa, liquidação.
    const checking = await env.account(userId, 10000);
    const savings = await env.account(userId, 0);
    const card = await env.cards.create(userId, {
      name: `Cartão ${label}`,
      closingDay: 10,
      dueDay: 17,
      creditLimit: 10000,
    });
    const purchase = await env.transactions.create(userId, {
      accountId: card.accountId,
      type: 'expense',
      amount: 300,
      description: 'Compra no cartão',
      transactionDate: dayFromToday(-2),
    });
    const invoiceId = (await prisma.transaction.findUniqueOrThrow({ where: { id: purchase.id } }))
      .invoiceId;
    if (invoiceId) {
      await env.payments.pay(userId, card.id, invoiceId, {
        sourceAccountId: checking,
        amount: 100,
        paymentDate: dayFromToday(0),
        idempotencyKey: key(),
      });
    }
    await env.transactions.refund(userId, purchase.id, {
      amount: 50,
      date: dayFromToday(0),
    } as any);
    await env.transactions.create(userId, {
      accountId: card.accountId,
      type: 'expense',
      amount: 900,
      description: 'Geladeira',
      transactionDate: dayFromToday(-1),
      recurrenceType: 'parcelado',
      installments: 3,
    });
    await env.transfers.create(userId, {
      fromAccountId: checking,
      toAccountId: savings,
      amount: 500,
      feeAmount: 5,
      date: dayFromToday(0),
      idempotencyKey: key(),
    });
    const rent = await env.transactions.create(userId, {
      accountId: checking,
      type: 'expense',
      amount: 800,
      description: 'Aluguel',
      transactionDate: dayFromToday(-5),
      settle: false,
    } as any);
    await env.settlements.settle(userId, rent.id, {
      amount: 200,
      date: dayFromToday(0),
      idempotencyKey: key(),
    });

    // Acesso e segurança (o trigger append-only vale para essa tabela).
    await prisma.userSecurityEvent.create({ data: { userId, type: 'login' } });
    await prisma.userSession.create({
      data: {
        userId,
        refreshTokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 3600_000),
        absoluteExpiresAt: new Date(Date.now() + 7200_000),
      },
    });

    // WhatsApp e IA: SetNull, o banco não leva sozinho.
    const contact = await prisma.whatsappContact.create({
      data: { userId, phoneNumber: e164, isVerified: true, verifiedAt: new Date() },
    });
    const revoked = await prisma.whatsappContact.create({
      data: {
        userId,
        phoneNumber: `${e164.slice(0, -1)}${(Number(e164.slice(-1)) + 1) % 10}`,
        revokedAt: new Date(),
      },
    });
    const conversation = await prisma.aiConversation.create({
      data: { userId, whatsappContactId: contact.id },
    });
    const message = await prisma.aiMessage.create({
      data: {
        conversationId: conversation.id,
        direction: 'inbound',
        content: `gastei 20 no mercado ${phone}`,
      },
    });
    await prisma.aiExtractedTransaction.create({
      data: {
        userId,
        rawInput: 'gastei 20',
        extractedPayload: { amount: 20 },
        confidence: 0.9,
        sourceMessageId: message.id,
      },
    });
    const failed = await prisma.opsFailedMessage.create({
      data: {
        dedupeKey: randomUUID(),
        source: 'whatsapp_inbound',
        sourceQueue: 'q',
        routingKey: 'r',
        errorType: 'x',
        errorMessage: 'x',
        attempts: 1,
        payload: { phone: e164, text: 'oi' },
        phoneHash: hashPhone(e164),
        failedAt: new Date(),
        retentionUntil: new Date(Date.now() + 86_400_000),
      },
    });

    // Cobrança, com dado pessoal onde o PSP costuma deixar.
    const subscription = await prisma.subscription.create({
      data: {
        userId,
        planId,
        status: 'active',
        provider: 'teste-privacidade',
        providerCustomerId: `cus_${randomUUID()}`,
        providerSubscriptionId: `sub_${randomUUID()}`,
      },
    });
    const payment = await prisma.payment.create({
      data: {
        userId,
        subscriptionId: subscription.id,
        provider: 'teste-privacidade',
        providerPaymentId: `pay_${randomUUID()}`,
        amount: '49.90',
        status: 'paid',
        dueAt: new Date(Date.now() - 30 * 86_400_000),
        // Pago há um mês: fora do prazo de arrependimento (os testes do prazo mudam isto).
        paidAt: new Date(Date.now() - 30 * 86_400_000),
      },
    });
    const personal = (extra: Record<string, unknown> = {}) => ({
      event: 'PAYMENT_CONFIRMED',
      payment: {
        id: payment.providerPaymentId,
        customer: subscription.providerCustomerId,
        subscription: subscription.providerSubscriptionId,
        externalReference: userId,
        value: 49.9,
        description: `Zeloo de ${email}`,
        customerName: `Fulano ${label}`,
        cpfCnpj: cpf,
        email,
        mobilePhone: phone,
        postalCode: '80240-000',
        ...extra,
      },
    });
    const linkedEvent = await prisma.paymentWebhookEvent.create({
      data: {
        provider: 'teste-privacidade',
        providerEventId: `evt_${randomUUID()}`,
        eventType: 'PAYMENT_CONFIRMED',
        status: 'processed',
        subscriptionId: subscription.id,
        sanitizedPayload: personal() as Prisma.InputJsonValue,
      },
    });
    // Nunca foi ligado a uma assinatura: só o texto do payload o liga ao usuário.
    const orphanEvent = await prisma.paymentWebhookEvent.create({
      data: {
        provider: 'teste-privacidade',
        providerEventId: `evt_${randomUUID()}`,
        eventType: 'CHECKOUT_CREATED',
        status: 'processed',
        sanitizedPayload: {
          checkout: { externalReference: userId, customer: subscription.providerCustomerId },
        },
      },
    });
    await prisma.subscriptionAudit.create({
      data: {
        subscriptionId: subscription.id,
        action: 'webhook',
        reason: `cobrança de ${email}`,
        metadata: { customerEmail: email, note: `usuário ${userId}` },
      },
    });

    return {
      userId,
      email,
      phone,
      e164,
      cpf,
      subscription,
      payment,
      contactIds: [contact.id, revoked.id],
      conversationId: conversation.id,
      failedId: failed.id,
      linkedEvent,
      orphanEvent,
    };
  }

  /** Quantas linhas de qualquer tabela com coluna `user_id` ainda apontam para o usuário. */
  async function leftovers(userId: string): Promise<Record<string, number>> {
    const tables = await prisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT DISTINCT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name IN ('user_id')`;
    const result: Record<string, number> = {};
    for (const { table_name } of tables) {
      const rows = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(
        `SELECT count(*)::bigint AS n FROM "${table_name}" WHERE "user_id" = $1`,
        userId,
      );
      if (Number(rows[0].n) > 0) result[table_name] = Number(rows[0].n);
    }
    return result;
  }

  const everything = async (ids: string[]) =>
    JSON.stringify(await prisma.paymentWebhookEvent.findMany({ where: { id: { in: ids } } })) +
    JSON.stringify(await prisma.subscriptionAudit.findMany({ where: { reason: { not: null } } }));

  it('exclui um usuário completo: nada com o id dele sobra, a cobrança fica sem dono', async () => {
    const mine = await fullUser('a', '1111');
    const other = await fullUser('b', '2222');

    const result = await service().execute(mine.userId, { requestedBy: 'user' });

    // Nada com o `user_id` dele em nenhuma tabela, existente ou futura.
    expect(await leftovers(mine.userId)).toEqual({});
    expect(await prisma.user.findUnique({ where: { id: mine.userId } })).toBeNull();

    // WhatsApp e IA: contato (inclusive o revogado), conversa, mensagens, falha da fila.
    expect(await prisma.whatsappContact.count({ where: { id: { in: mine.contactIds } } })).toBe(0);
    expect(await prisma.aiConversation.count({ where: { id: mine.conversationId } })).toBe(0);
    expect(await prisma.aiMessage.count({ where: { conversationId: mine.conversationId } })).toBe(
      0,
    );
    expect(await prisma.opsFailedMessage.count({ where: { id: mine.failedId } })).toBe(0);
    expect(result.whatsappContactsDeleted).toBe(2);

    // Cobrança retida, sem dono, cancelada, com a trilha da exclusão.
    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { id: mine.subscription.id },
    });
    expect(sub.userId).toBeNull();
    expect(sub.status).toBe('canceled');
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: mine.payment.id } });
    expect(payment.userId).toBeNull();
    expect(payment.providerPaymentId).toBe(mine.payment.providerPaymentId);
    expect(
      await prisma.subscriptionAudit.count({
        where: { subscriptionId: sub.id, action: 'account_deleted' },
      }),
    ).toBe(1);

    // Dado pessoal fora dos payloads e das auditorias; ids do PSP ficam.
    const text = await everything([mine.linkedEvent.id, mine.orphanEvent.id]);
    for (const personal of [
      mine.email,
      mine.cpf,
      mine.cpf.replace(/\D/g, ''),
      mine.userId,
      mine.phone,
      'Fulano a',
      '80240-000',
    ]) {
      expect(text).not.toContain(personal);
    }
    expect(text).toContain(String(mine.subscription.providerCustomerId));
    expect(text).toContain(String(mine.payment.providerPaymentId));
    // O evento sem vínculo passou a apontar para a assinatura: a retenção o leva junto dela.
    expect(
      (await prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { id: mine.orphanEvent.id } }))
        .subscriptionId,
    ).toBe(sub.id);

    // PSP: assinatura cancelada antes, cliente removido depois, e-mail ao endereço capturado.
    expect(cancelSubscription).toHaveBeenCalledWith({
      providerSubscriptionId: mine.subscription.providerSubscriptionId,
    });
    expect(deleteCustomer).toHaveBeenCalledWith(mine.subscription.providerCustomerId);
    expect(sendAccountDeleted).toHaveBeenCalledWith(
      expect.objectContaining({ to: mine.email, hadSubscription: true }),
    );
    expect(result).toMatchObject({
      emailSent: true,
      providerCustomersDeleted: 1,
      subscriptionsCanceled: 1,
    });

    // O outro usuário não sentiu nada.
    expect(await prisma.user.findUnique({ where: { id: other.userId } })).not.toBeNull();
    expect(await prisma.transaction.count({ where: { userId: other.userId } })).toBeGreaterThan(0);
    expect(await prisma.whatsappContact.count({ where: { id: { in: other.contactIds } } })).toBe(2);
    expect(
      (await prisma.subscription.findUniqueOrThrow({ where: { id: other.subscription.id } }))
        .userId,
    ).toBe(other.userId);
    expect(
      JSON.stringify(
        (
          await prisma.paymentWebhookEvent.findUniqueOrThrow({
            where: { id: other.linkedEvent.id },
          })
        ).sanitizedPayload,
      ),
    ).toContain(other.email);

    // O e-mail e o telefone podem ser usados num novo cadastro.
    await expect(
      prisma.user.create({
        data: { name: 'Volta', email: mine.email, passwordHash: 'x', profileType: 'individual' },
      }),
    ).resolves.toBeDefined();
    await expect(
      prisma.whatsappContact.create({ data: { phoneNumber: mine.e164 } }),
    ).resolves.toBeDefined();
    await prisma.whatsappContact.deleteMany({ where: { phoneNumber: mine.e164 } });
    await prisma.user.deleteMany({ where: { email: mine.email } });
  });

  it('a conversa sob o contato de outro usuário também sai (não depende da cascata do contato)', async () => {
    const mine = await fullUser('c', '3333');
    const other = await fullUser('d', '4444');
    // Conversa do usuário pendurada no contato de OUTRO (o contato mudou de dono).
    const stray = await prisma.aiConversation.create({
      data: { userId: mine.userId, whatsappContactId: other.contactIds[0] },
    });

    await service().execute(mine.userId, { requestedBy: 'user' });

    expect(await prisma.aiConversation.count({ where: { id: stray.id } })).toBe(0);
    // O contato do outro continua.
    expect(await prisma.whatsappContact.count({ where: { id: other.contactIds[0] } })).toBe(1);
  });

  it('se o Asaas não cancela a assinatura, aborta antes de tocar em qualquer dado', async () => {
    const mine = await fullUser('e', '5555');
    cancelSubscription.mockRejectedValue(new PaymentProviderError('unavailable', 'sem resposta'));

    await expect(service().execute(mine.userId, { requestedBy: 'user' })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(await prisma.user.findUnique({ where: { id: mine.userId } })).not.toBeNull();
    expect(await prisma.whatsappContact.count({ where: { id: { in: mine.contactIds } } })).toBe(2);
    expect(
      (await prisma.subscription.findUniqueOrThrow({ where: { id: mine.subscription.id } })).status,
    ).toBe('active');
    expect(sendAccountDeleted).not.toHaveBeenCalled();
  });

  it('falha ao remover o cliente no Asaas ou ao enviar o e-mail não desfaz a exclusão', async () => {
    const mine = await fullUser('f', '6666');
    deleteCustomer.mockRejectedValue(new PaymentProviderError('validation', 'tem cobrança'));
    sendAccountDeleted.mockRejectedValue(new Error('Resend fora do ar'));

    const result = await service().execute(mine.userId, { requestedBy: 'user' });

    expect(await prisma.user.findUnique({ where: { id: mine.userId } })).toBeNull();
    expect(result).toMatchObject({ providerCustomersFailed: 1, emailSent: false });
  });

  it('o preview não altera nada e conta o que sairia', async () => {
    const mine = await fullUser('g', '7777');

    const preview = await service().preview(mine.userId);

    expect(preview.whatsapp).toMatchObject({
      contacts: 2,
      conversations: 1,
      messages: 1,
      failedMessages: 1,
    });
    expect(preview.willDelete.transactions).toBeGreaterThan(0);
    expect(preview.retained).toMatchObject({ subscriptions: 1, payments: 1 });
    expect(preview.provider).toEqual({ liveSubscriptions: 1, customers: 1 });
    expect(JSON.stringify(preview)).not.toContain(mine.email);
    expect(await prisma.user.findUnique({ where: { id: mine.userId } })).not.toBeNull();
    expect(cancelSubscription).not.toHaveBeenCalled();
    await service().execute(mine.userId, { requestedBy: 'user' });
  });

  it('aviso tardio do PSP sobre a assinatura anonimizada só registra a cobrança', async () => {
    const mine = await fullUser('h', '8888');
    await service().execute(mine.userId, { requestedBy: 'user' });
    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { id: mine.subscription.id },
      include: { plan: true },
    });
    // Outra assinatura anônima, sem relação: nunca pode ser cancelada por tabela.
    const innocent = await prisma.subscription.create({
      data: {
        userId: null,
        planId,
        status: 'active',
        provider: 'teste-privacidade',
        providerSubscriptionId: `sub_${randomUUID()}`,
      },
    });

    const state = new SubscriptionStateService();
    const charges = new ChargeSyncService(
      {
        ...provider,
        name: 'teste-privacidade',
        getSubscription: async () => ({ interval: 'monthly' }),
      } as any,
      prisma,
      new SubscriptionService(prisma, state, new SubscriptionAuditService(prisma)),
      state,
      new PaymentService(prisma),
    );
    const late = (status: string, id: string) => ({
      id,
      status,
      amount: '49.90',
      currency: 'BRL',
      dueAt: new Date(),
      paidAt: status === 'paid' ? new Date() : null,
      providerSubscriptionId: sub.providerSubscriptionId,
      providerCustomerId: null,
      providerCheckoutId: null,
    });

    // Uma cobrança paga depois do cancelamento: não reabre a assinatura.
    const paidId = `pay_${randomUUID()}`;
    await charges.sync(sub, late('paid', paidId) as any, 'webhook');
    // Um estorno do pagamento retido.
    await charges.sync(sub, late('refunded', mine.payment.providerPaymentId!) as any, 'webhook');

    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(after.status).toBe('canceled');
    expect(after.userId).toBeNull();
    const recorded = await prisma.payment.findFirstOrThrow({
      where: { providerPaymentId: paidId },
    });
    expect(recorded.userId).toBeNull();
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id: mine.payment.id } })).status,
    ).toBe('refunded');
    // A cobrança paga depois da exclusão manda cancelar a assinatura no PSP (além do
    // cancelamento da própria exclusão); o estorno não cancela nada. A assinatura
    // sem relação ficou como estava.
    expect(cancelSubscription).toHaveBeenCalledTimes(2);
    expect(
      (await prisma.subscription.findUniqueOrThrow({ where: { id: innocent.id } })).status,
    ).toBe('active');
  });
  it('checkout pendente (sem id no PSP) pago depois da exclusão: o PSP é mandado cancelar', async () => {
    const mine = await fullUser('p', '7777');
    // Assinatura que só tem o checkout: ainda não conhece o id do PSP.
    const pending = await prisma.subscription.create({
      data: {
        userId: mine.userId,
        planId,
        status: 'pending',
        provider: 'teste-privacidade',
        providerCheckoutId: `chk_${randomUUID()}`,
      },
    });
    await service().execute(mine.userId, { requestedBy: 'user' });
    // A exclusão só conhecia a assinatura ativa.
    expect(cancelSubscription).toHaveBeenCalledTimes(1);

    const state = new SubscriptionStateService();
    const charges = new ChargeSyncService(
      { ...provider, name: 'teste-privacidade' } as any,
      prisma,
      new SubscriptionService(prisma, state, new SubscriptionAuditService(prisma)),
      state,
      new PaymentService(prisma),
    );
    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { id: pending.id },
      include: { plan: true },
    });
    const newPspId = `sub_${randomUUID()}`;
    await charges.sync(
      sub,
      {
        id: `pay_${randomUUID()}`,
        status: 'paid',
        amount: '49.90',
        currency: 'BRL',
        dueAt: new Date(),
        paidAt: new Date(),
        providerSubscriptionId: newPspId,
        providerCustomerId: null,
        providerCheckoutId: pending.providerCheckoutId,
      } as any,
      'webhook',
    );

    // A primeira cobrança paga revela o id do PSP, e é ele que é cancelado.
    expect(cancelSubscription).toHaveBeenLastCalledWith({ providerSubscriptionId: newPspId });
    expect(cancelSubscription).toHaveBeenCalledTimes(2);
  });

  it('assinatura que muda durante a exclusão aborta tudo e a nova tentativa cancela no PSP', async () => {
    const mine = await fullUser('r', '6666');
    const pending = await prisma.subscription.create({
      data: { userId: mine.userId, planId, status: 'pending', provider: 'teste-privacidade' },
    });
    const newPspId = `sub_${randomUUID()}`;
    // Um webhook ativa a pendente no intervalo entre a leitura e a transação.
    cancelSubscription.mockImplementationOnce(async () => {
      await prisma.subscription.update({
        where: { id: pending.id },
        data: { status: 'active', providerSubscriptionId: newPspId },
      });
    });

    await expect(service().execute(mine.userId, { requestedBy: 'user' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    // Nada foi apagado.
    expect(await prisma.user.findUnique({ where: { id: mine.userId } })).not.toBeNull();
    expect(await prisma.transaction.count({ where: { userId: mine.userId } })).toBeGreaterThan(0);
    expect(sendAccountDeleted).not.toHaveBeenCalled();

    // De novo: agora a assinatura é conhecida e é cancelada no PSP.
    await service().execute(mine.userId, { requestedBy: 'user' });
    expect(cancelSubscription).toHaveBeenCalledWith({ providerSubscriptionId: newPspId });
    expect(await prisma.user.findUnique({ where: { id: mine.userId } })).toBeNull();
  });

  it('quem só tinha a linha do plano gratuito não recebe aviso de assinatura cancelada', async () => {
    const mine = await fullUser('g', '5555');
    await prisma.subscription.deleteMany({ where: { userId: mine.userId } });
    await prisma.subscription.create({
      data: { userId: mine.userId, planId, status: 'active', provider: null },
    });

    await service().execute(mine.userId, { requestedBy: 'user' });

    expect(sendAccountDeleted).toHaveBeenCalledWith(
      expect.objectContaining({ hadSubscription: false }),
    );
    expect(cancelSubscription).not.toHaveBeenCalled();
  });

  it('o nome do titular em texto livre do PSP também sai do que fica retido', async () => {
    const mine = await fullUser('n', '4444');
    await prisma.user.update({
      where: { id: mine.userId },
      data: { name: 'Maria Aparecida Souza' },
    });
    await prisma.paymentWebhookEvent.update({
      where: { id: mine.linkedEvent.id },
      data: {
        sanitizedPayload: { payment: { description: 'Zeloo - Maria Aparecida Souza' } },
        lastError: 'falha ao cobrar Maria Aparecida Souza',
      },
    });

    await service().execute(mine.userId, { requestedBy: 'user' });

    const event = await prisma.paymentWebhookEvent.findUniqueOrThrow({
      where: { id: mine.linkedEvent.id },
    });
    expect(JSON.stringify(event)).not.toContain('Maria Aparecida');
  });
  it('telefone entregue sem o nono dígito: a mensagem com falha também sai', async () => {
    const mine = await fullUser('v', '3333');
    // O cadastro tem o celular com 9 dígitos; a Meta entregou sem o primeiro 9.
    const digits = mine.phone.replace(/\D/g, ''); // 41 99999 3333
    const legacy = `+55${digits.slice(0, 2)}${digits.slice(3)}`;
    const failed = await prisma.opsFailedMessage.create({
      data: {
        dedupeKey: randomUUID(),
        source: 'whatsapp_inbound',
        sourceQueue: 'q',
        routingKey: 'r',
        errorType: 'x',
        errorMessage: 'x',
        attempts: 1,
        payload: { phone: legacy, text: 'oi' },
        phoneHash: hashPhone(legacy),
        failedAt: new Date(),
        retentionUntil: new Date(Date.now() + 86_400_000),
      },
    });

    await service().execute(mine.userId, { requestedBy: 'user' });

    expect(await prisma.opsFailedMessage.count({ where: { id: failed.id } })).toBe(0);
  });

  it('o motivo da recusa, texto do PSP, perde o dado pessoal na assinatura retida', async () => {
    const mine = await fullUser('m', '2222');
    await prisma.subscription.update({
      where: { id: mine.subscription.id },
      data: {
        lastPaymentFailureAt: new Date(),
        lastPaymentFailureReason: `Cartão de ${mine.email} recusado`,
      },
    });

    await service().execute(mine.userId, { requestedBy: 'user' });

    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { id: mine.subscription.id },
    });
    expect(sub.lastPaymentFailureReason).not.toContain(mine.email);
    expect(sub.lastPaymentFailureReason).toContain('recusado');
  });

  it('duas exclusões ao mesmo tempo: uma conclui, a outra responde "não encontrada"', async () => {
    const mine = await fullUser('c', '1111');

    const results = await Promise.allSettled([
      service().execute(mine.userId, { requestedBy: 'user' }),
      service().execute(mine.userId, { requestedBy: 'script' }),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(NotFoundException);
    expect(await prisma.user.findUnique({ where: { id: mine.userId } })).toBeNull();
  });
  it('checkout aberto e nunca pago: o e-mail não diz que uma assinatura foi cancelada', async () => {
    const mine = await fullUser('k', '9990');
    await prisma.subscription.deleteMany({ where: { userId: mine.userId } });
    await prisma.subscription.create({
      data: { userId: mine.userId, planId, status: 'pending', provider: 'teste-privacidade' },
    });

    await service().execute(mine.userId, { requestedBy: 'user' });

    expect(sendAccountDeleted).toHaveBeenCalledWith(
      expect.objectContaining({ hadSubscription: false }),
    );
  });
  it('pagou dentro do prazo de arrependimento: o cliente do Asaas fica, para o estorno', async () => {
    const mine = await fullUser('w', '9991');
    await prisma.payment.update({
      where: { id: mine.payment.id },
      data: { paidAt: new Date(), dueAt: new Date() },
    });

    const result = await service().execute(mine.userId, { requestedBy: 'user' });

    expect(deleteCustomer).not.toHaveBeenCalled();
    expect(result).toMatchObject({ providerCustomersKept: 1, providerCustomersDeleted: 0 });
    // A assinatura sem dono ainda aponta para o cliente: é o que a retenção usa depois.
    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { id: mine.subscription.id },
    });
    expect(sub.providerCustomerId).toBe(mine.subscription.providerCustomerId);
  });

  it('checkout que grava durante a exclusão é visto sob a trava do usuário', async () => {
    const mine = await fullUser('l', '9992');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    // Um checkout aberto e ainda não confirmado: invisível para a leitura da exclusão.
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.subscription.create({
          data: { userId: mine.userId, planId, status: 'pending', provider: 'teste-privacidade' },
        });
        await gate;
      },
      { timeout: 20_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 150));

    const attempt = service()
      .execute(mine.userId, { requestedBy: 'user' })
      .then(
        () => 'done',
        (error: unknown) => error,
      );
    await new Promise((resolve) => setTimeout(resolve, 700));
    release();
    await holder;

    expect(await attempt).toBeInstanceOf(ConflictException);
    expect(await prisma.user.findUnique({ where: { id: mine.userId } })).not.toBeNull();
  });
});
