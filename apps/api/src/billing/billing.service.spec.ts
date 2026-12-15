import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { BillingService } from './billing.service';
import { PaymentProviderError } from './providers/payment-provider.errors';

function setup(env: Record<string, string | undefined> = {}) {
  const provider = {
    name: 'asaas',
    requiredCustomerFields: [
      'document',
      'phone',
      'postalCode',
      'street',
      'addressNumber',
      'neighborhood',
    ],
    createCustomer: jest.fn().mockResolvedValue({ id: 'cus_1' }),
    createCheckout: jest.fn().mockResolvedValue({
      checkoutUrl: 'https://asaas/checkout/1',
      providerCheckoutId: 'chk_1',
      expiresAt: new Date('2026-10-13T13:00:00Z'),
    }),
    cancelSubscription: jest.fn().mockResolvedValue(undefined),
  };
  const prisma = {
    plan: { findUnique: jest.fn().mockResolvedValue(PLAN) },
    user: {
      findUniqueOrThrow: jest.fn().mockResolvedValue(USER),
      findUnique: jest.fn().mockResolvedValue(USER),
    },
    // Pagamento de checkout anterior em análise: nenhum, salvo o teste dizer.
    subscription: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const subscriptions = {
    getActivePlans: jest.fn(),
    prepareCheckoutSubscription: jest.fn().mockResolvedValue({ id: 's_new' }),
    attachCustomer: jest.fn().mockResolvedValue({}),
    attachCheckout: jest.fn().mockResolvedValue({}),
    expireCheckout: jest.fn().mockResolvedValue(true),
    activateFreeSubscription: jest.fn().mockResolvedValue({}),
    scheduleCancellation: jest.fn().mockResolvedValue({}),
  };
  // Regra de acesso real o bastante para o serviço: só `active` e teste válido.
  const access = {
    currentSubscription: jest.fn().mockResolvedValue(null),
    evaluate: jest.fn((sub: { status: string } | null) => ({
      allowed: sub?.status === 'active' || sub?.status === 'trialing',
      reason: 'x',
    })),
    // Sem isenção: devolve o acesso como veio.
    withExemption: jest.fn(async (_userId: string, access: unknown) => access),
  };
  const values: Record<string, string | undefined> = { WEB_URL: 'http://localhost:3000', ...env };
  const config = { get: jest.fn((key: string) => values[key]) };

  // Sem direito a reembolso, salvo o teste dizer.
  const refunds = {
    stateFor: jest.fn().mockResolvedValue(null),
    request: jest.fn().mockResolvedValue(undefined),
  };
  const service = new BillingService(
    provider as any,
    prisma as any,
    subscriptions as any,
    access as any,
    config as any,
    refunds as any,
  );
  return { service, provider, prisma, subscriptions, access, refunds };
}

const PLAN = {
  id: 'plan_1',
  code: 'vellun-mensal',
  isActive: true,
  interval: 'monthly',
  price: { toString: () => '49.90' },
  currency: 'BRL',
};

const USER = {
  id: 'u1',
  name: 'Fulano',
  email: 'f@x.com',
  phone: '(41) 99999-9999',
  postalCode: '80240-000',
  street: 'Rua das Flores',
  addressNumber: '123',
  complement: null,
  neighborhood: 'Centro',
  city: 'Curitiba',
  state: 'PR',
  individualProfile: { cpf: '111' },
  businessProfile: null,
};

/** Ordem em que cada dublê foi chamado pela primeira vez. */
const order = (mock: jest.Mock) => mock.mock.invocationCallOrder[0];

describe('BillingService.createCheckout', () => {
  it('cria cliente e checkout sem ativar a assinatura', async () => {
    const { service, provider, subscriptions } = setup();

    const result = await service.createCheckout('u1', { planId: 'plan_1' });

    expect(provider.createCustomer).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        document: '111',
        postalCode: '80240-000',
        street: 'Rua das Flores',
        addressNumber: '123',
        neighborhood: 'Centro',
      }),
    );
    expect(provider.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ planCode: 'vellun-mensal', providerCustomerId: 'cus_1' }),
    );
    expect(subscriptions.activateFreeSubscription).not.toHaveBeenCalled();
    expect(result).toEqual({ checkoutUrl: 'https://asaas/checkout/1' });
  });

  it('grava a assinatura local antes do PSP, o cliente assim que existe, e o checkout por último', async () => {
    const { service, provider, subscriptions } = setup();

    await service.createCheckout('u1', { planId: 'plan_1' });

    // A linha nasce já marcada com o PSP do checkout.
    expect(subscriptions.prepareCheckoutSubscription).toHaveBeenCalledWith(
      'u1',
      'plan_1',
      'asaas',
      null,
    );
    expect(subscriptions.attachCustomer).toHaveBeenCalledWith('s_new', 'cus_1');
    expect(subscriptions.attachCheckout).toHaveBeenCalledWith('s_new', {
      providerCheckoutId: 'chk_1',
      expiresAt: new Date('2026-10-13T13:00:00Z'),
    });
    // É o id da assinatura local que identifica o checkout no PSP.
    expect(provider.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ externalReference: 's_new' }),
    );

    expect(order(subscriptions.prepareCheckoutSubscription)).toBeLessThan(
      order(provider.createCustomer),
    );
    expect(order(provider.createCustomer)).toBeLessThan(order(subscriptions.attachCustomer));
    expect(order(subscriptions.attachCustomer)).toBeLessThan(order(provider.createCheckout));
    expect(order(provider.createCheckout)).toBeLessThan(order(subscriptions.attachCheckout));
  });

  it('reusa providerCustomerId existente', async () => {
    const { service, provider, subscriptions, access } = setup();
    access.currentSubscription.mockResolvedValue({
      provider: 'asaas',
      providerCustomerId: 'cus_existing',
      status: 'canceled',
    });

    await service.createCheckout('u1', { planId: 'plan_1' });

    expect(provider.createCustomer).not.toHaveBeenCalled();
    expect(subscriptions.attachCustomer).not.toHaveBeenCalled();
    expect(subscriptions.prepareCheckoutSubscription).toHaveBeenCalledWith(
      'u1',
      'plan_1',
      'asaas',
      'cus_existing',
    );
    expect(provider.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ providerCustomerId: 'cus_existing' }),
    );
  });

  it('cliente de outro PSP não é reusado: cria um no configurado', async () => {
    const { service, provider, subscriptions, access } = setup();
    access.currentSubscription.mockResolvedValue({
      provider: 'outro_psp',
      providerCustomerId: 'cus_de_la',
      status: 'canceled',
    });

    await service.createCheckout('u1', { planId: 'plan_1' });

    expect(subscriptions.prepareCheckoutSubscription).toHaveBeenCalledWith(
      'u1',
      'plan_1',
      'asaas',
      null,
    );
    expect(provider.createCustomer).toHaveBeenCalled();
    expect(provider.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ providerCustomerId: 'cus_1' }),
    );
  });
  it('falha ao abrir o checkout no PSP não deixa a assinatura presa em pending', async () => {
    const { service, provider, subscriptions } = setup();
    provider.createCheckout.mockRejectedValue(new Error('PSP fora'));

    await expect(service.createCheckout('u1', { planId: 'plan_1' })).rejects.toThrow('PSP fora');

    // O cliente criado antes da falha já ficou gravado: a próxima tentativa o reusa.
    expect(subscriptions.attachCustomer).toHaveBeenCalledWith('s_new', 'cus_1');
    expect(subscriptions.expireCheckout).toHaveBeenCalledWith(
      's_new',
      'checkout',
      expect.any(String),
    );
  });

  it('se nem a expiração puder ser gravada, o erro que sobe é o do PSP', async () => {
    const { service, provider, subscriptions } = setup();
    provider.createCheckout.mockRejectedValue(new Error('PSP fora'));
    subscriptions.expireCheckout.mockRejectedValue(new Error('banco fora'));

    await expect(service.createCheckout('u1', { planId: 'plan_1' })).rejects.toThrow('PSP fora');
  });

  it('rejeita quando os dados de cobrança estão incompletos, antes de criar qualquer coisa', async () => {
    const { service, provider, prisma, subscriptions } = setup();
    prisma.user.findUniqueOrThrow.mockResolvedValue({
      ...USER,
      postalCode: null,
      street: null,
      addressNumber: null,
      neighborhood: null,
    });

    await expect(service.createCheckout('u1', { planId: 'plan_1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(subscriptions.prepareCheckoutSubscription).not.toHaveBeenCalled();
    expect(provider.createCustomer).not.toHaveBeenCalled();
  });

  it('conta sem CPF (cadastro só com dados pessoais) não assina', async () => {
    const { service, prisma, subscriptions } = setup();
    prisma.user.findUniqueOrThrow.mockResolvedValue({ ...USER, individualProfile: null });

    await expect(service.createCheckout('u1', { planId: 'plan_1' })).rejects.toThrow(
      'Complete seus dados de cobrança em "Minha Conta" antes de assinar (faltando: CPF/CNPJ).',
    );
    expect(subscriptions.prepareCheckoutSubscription).not.toHaveBeenCalled();
  });

  it('o que falta no cadastro é o que o PSP declara exigir', async () => {
    const { service, provider, prisma, subscriptions } = setup();
    // Um PSP que também exige o documento.
    provider.requiredCustomerFields = ['document', 'phone'];
    prisma.user.findUniqueOrThrow.mockResolvedValue({
      ...USER,
      phone: null,
      individualProfile: null,
      // Endereço vazio não importa para este PSP.
      postalCode: null,
    });

    await expect(service.createCheckout('u1', { planId: 'plan_1' })).rejects.toThrow(
      /faltando: CPF\/CNPJ, celular/,
    );
    expect(subscriptions.prepareCheckoutSubscription).not.toHaveBeenCalled();
  });

  it('rejeita quando já há assinatura ativa', async () => {
    const { service, subscriptions, access } = setup();
    access.currentSubscription.mockResolvedValue({ status: 'active' });

    await expect(service.createCheckout('u1', { planId: 'plan_1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejeita durante o período de teste ainda válido', async () => {
    const { service, subscriptions, access } = setup();
    access.currentSubscription.mockResolvedValue({ status: 'trialing' });

    await expect(service.createCheckout('u1', { planId: 'plan_1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it.each(['past_due', 'unpaid', 'pending', 'expired', 'canceled'])(
    'quem está %s pode abrir um checkout novo',
    async (status) => {
      const { service, subscriptions, access } = setup();
      access.currentSubscription.mockResolvedValue({
        status,
        providerCustomerId: 'cus_existing',
      });
      // Inadimplente dentro do grace ainda tem acesso, e mesmo assim pode regularizar.
      access.evaluate.mockReturnValue({ allowed: true, reason: 'grace_period' });

      await expect(service.createCheckout('u1', { planId: 'plan_1' })).resolves.toEqual({
        checkoutUrl: 'https://asaas/checkout/1',
      });
    },
  );

  it('recusa um checkout novo enquanto o pagamento do anterior está em análise no PSP', async () => {
    const { service, provider, prisma, subscriptions } = setup();
    prisma.subscription.findFirst.mockResolvedValue({ id: 's_em_analise' });

    await expect(service.createCheckout('u1', { planId: 'plan_1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );

    expect(prisma.subscription.findFirst).toHaveBeenCalledWith({
      // Recusado o pagamento, ele não bloqueia mais uma nova tentativa.
      where: {
        userId: 'u1',
        // A de outro PSP ninguém mais resolve aqui: bloquearia para sempre.
        provider: 'asaas',
        status: 'pending',
        providerSubscriptionId: { not: null },
        lastPaymentFailureAt: null,
      },
      select: { id: true },
    });
    expect(subscriptions.prepareCheckoutSubscription).not.toHaveBeenCalled();
    expect(provider.createCheckout).not.toHaveBeenCalled();
  });

  it('rejeita plano inexistente', async () => {
    const { service, prisma } = setup();
    prisma.plan.findUnique.mockResolvedValue(null);

    await expect(service.createCheckout('u1', { planId: 'x' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  describe('plano gratuito', () => {
    const FREE = { ...PLAN, price: { toString: () => '0.00' } };

    it('fora de produção ativa direto, sem passar pelo PSP', async () => {
      const { service, provider, prisma, subscriptions } = setup({ NODE_ENV: 'development' });
      prisma.plan.findUnique.mockResolvedValue(FREE);

      const result = await service.createCheckout('u1', { planId: 'plan_1' });

      expect(subscriptions.activateFreeSubscription).toHaveBeenCalled();
      expect(provider.createCheckout).not.toHaveBeenCalled();
      expect(result.checkoutUrl).toContain('status=success');
    });

    it('em produção não existe: responde como plano não encontrado', async () => {
      const { service, prisma, subscriptions } = setup({ NODE_ENV: 'production' });
      prisma.plan.findUnique.mockResolvedValue(FREE);

      await expect(service.createCheckout('u1', { planId: 'plan_1' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(subscriptions.activateFreeSubscription).not.toHaveBeenCalled();
    });
  });
});

describe('BillingService.getSubscriptionState', () => {
  it('devolve a última recusa de pagamento, para a tela explicar', async () => {
    const { service, access } = setup();
    const at = new Date('2026-10-19T12:00:00Z');
    access.currentSubscription.mockResolvedValue({
      id: 's1',
      status: 'unpaid',
      plan: PLAN,
      lastPaymentFailureAt: at,
      lastPaymentFailureReason: 'card_refused',
    });

    const state = await service.getSubscriptionState('u1');

    expect(state.lastPaymentFailure).toEqual({ at, reason: 'card_refused' });
  });

  it('sem recusa registrada, é nulo', async () => {
    const { service, access } = setup();
    access.currentSubscription.mockResolvedValue({ id: 's1', status: 'active', plan: PLAN });

    expect((await service.getSubscriptionState('u1')).lastPaymentFailure).toBeNull();
  });

  describe('reembolso a que a assinatura dá direito', () => {
    const refund = {
      paymentId: 'pay-1',
      daysLeft: 4,
      automatic: true,
      requested: false,
      confirmed: false,
    };

    function withRefund(status = 'active') {
      const ctx = setup();
      ctx.access.currentSubscription.mockResolvedValue({ id: 's1', status, plan: PLAN });
      ctx.refunds.stateFor.mockResolvedValue(refund);
      return ctx;
    }

    it('vai para a tela sem o id do pagamento', async () => {
      const { service, refunds } = withRefund();
      expect((await service.getSubscriptionState('u1')).refundWindow).toEqual({
        daysLeft: 4,
        automatic: true,
        requested: false,
        confirmed: false,
      });
      expect(refunds.stateFor).toHaveBeenCalledWith('u1', 's1');
    });

    it.each(['pending', 'canceled', 'unpaid', 'expired'])(
      'assinatura %s não está em vigor: sem reembolso, e nem consulta',
      async (status) => {
        const { service, refunds } = withRefund(status);
        expect((await service.getSubscriptionState('u1')).refundWindow).toBeNull();
        expect(refunds.stateFor).not.toHaveBeenCalled();
      },
    );
  });

  describe('dados de cobrança que faltam (a tela bloqueia a assinatura com eles)', () => {
    it('conta recém-criada: CPF e endereço, na ordem que o PSP declara', async () => {
      const { service, prisma } = setup();
      prisma.user.findUnique.mockResolvedValue({
        ...USER,
        individualProfile: null,
        postalCode: null,
        street: null,
        addressNumber: null,
        complement: null,
        neighborhood: null,
        city: null,
        state: null,
      });

      expect((await service.getSubscriptionState('u1')).missingBillingFields).toEqual([
        'document',
        'postalCode',
        'street',
        'addressNumber',
        'neighborhood',
      ]);
    });

    it('cadastro completo: nada falta (cidade e UF não são exigidas)', async () => {
      const { service, prisma } = setup();
      prisma.user.findUnique.mockResolvedValue({ ...USER, city: null, state: null });

      expect((await service.getSubscriptionState('u1')).missingBillingFields).toEqual([]);
    });

    it('com cliente já criado neste PSP, nada falta: o checkout o reusa', async () => {
      const { service, prisma, access } = setup();
      // Quem regulariza um pagamento atrasado não pode ser bloqueado por um
      // cadastro antigo incompleto: o PSP já tem o cliente.
      access.currentSubscription.mockResolvedValue({
        id: 's1',
        status: 'past_due',
        plan: PLAN,
        provider: 'asaas',
        providerCustomerId: 'cus_1',
      });
      prisma.user.findUnique.mockResolvedValue({ ...USER, postalCode: null });

      expect((await service.getSubscriptionState('u1')).missingBillingFields).toEqual([]);
      // A cada carga do app: quem já assina não paga a leitura do cadastro.
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('usuário que sumiu no meio da sessão: tudo falta, sem erro 500', async () => {
      const { service, prisma } = setup();
      prisma.user.findUnique.mockResolvedValue(null);

      expect((await service.getSubscriptionState('u1')).missingBillingFields).toHaveLength(6);
    });

    it('cliente de outro PSP não conta: o cadastro precisa estar completo', async () => {
      const { service, prisma, access } = setup();
      access.currentSubscription.mockResolvedValue({
        id: 's1',
        status: 'canceled',
        plan: PLAN,
        provider: 'outro_psp',
        providerCustomerId: 'cus_de_la',
      });
      prisma.user.findUnique.mockResolvedValue({ ...USER, postalCode: null });

      expect((await service.getSubscriptionState('u1')).missingBillingFields).toEqual([
        'postalCode',
      ]);
    });
  });
});

describe('BillingService.cancel', () => {
  const current = {
    id: 's1',
    status: 'active',
    provider: 'asaas',
    providerSubscriptionId: 'sub_1',
    cancelAtPeriodEnd: false,
  };

  it('grava a intenção antes de avisar o PSP', async () => {
    const { service, provider, subscriptions, access } = setup();
    access.currentSubscription.mockResolvedValue(current);

    await service.cancel('u1');

    expect(subscriptions.scheduleCancellation).toHaveBeenCalledWith('s1', 'user');
    expect(provider.cancelSubscription).toHaveBeenCalledWith({ providerSubscriptionId: 'sub_1' });
    // O aviso de cancelamento do PSP não pode chegar com a flag ainda falsa.
    expect(order(subscriptions.scheduleCancellation)).toBeLessThan(
      order(provider.cancelSubscription),
    );
  });

  it('se o PSP falha, a intenção fica gravada: o erro não diz se ele cancelou ou não', async () => {
    const { service, provider, subscriptions, access } = setup();
    access.currentSubscription
      .mockResolvedValueOnce(current)
      .mockResolvedValue({ ...current, cancelAtPeriodEnd: true, status: 'active' });
    provider.cancelSubscription.mockRejectedValue(new Error('timeout'));

    // Desfazer aqui faria o aviso de exclusão do PSP, se ele tiver cancelado,
    // derrubar na hora o acesso que o usuário ainda tem pago.
    await expect(service.cancel('u1')).resolves.toMatchObject({ cancelAtPeriodEnd: true });
    expect(subscriptions.scheduleCancellation).toHaveBeenCalledTimes(1);
  });

  it('pedido repetido não regrava a intenção, mas refaz o cancelamento no PSP', async () => {
    const { service, provider, subscriptions, access } = setup();
    access.currentSubscription.mockResolvedValue({ ...current, cancelAtPeriodEnd: true });

    await service.cancel('u1');

    expect(subscriptions.scheduleCancellation).not.toHaveBeenCalled();
    // É o que destrava quem ficou com a flag gravada e o PSP sem ter recebido.
    expect(provider.cancelSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ providerSubscriptionId: 'sub_1' }),
    );
  });

  it('assinatura de outro PSP não vai para o configurado: agenda aqui e alerta', async () => {
    const { service, provider, subscriptions, access } = setup();
    access.currentSubscription.mockResolvedValue({ ...current, provider: 'outro_psp' });
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await service.cancel('u1');

    expect(subscriptions.scheduleCancellation).toHaveBeenCalledWith('s1', 'user');
    // O 404 deste PSP seria lido como "já cancelada", e lá seguiria cobrando.
    expect(provider.cancelSubscription).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('outro_psp'));
    error.mockRestore();
  });

  it('assinatura sem vínculo no PSP só agenda aqui', async () => {
    const { service, provider, subscriptions, access } = setup();
    access.currentSubscription.mockResolvedValue({ ...current, providerSubscriptionId: null });

    await service.cancel('u1');

    expect(subscriptions.scheduleCancellation).toHaveBeenCalledWith('s1', 'user');
    expect(provider.cancelSubscription).not.toHaveBeenCalled();
  });

  it.each(['pending', 'unpaid', 'expired', 'canceled'])(
    'recusa cancelar o que não está em vigor (%s)',
    async (status) => {
      const { service, provider, subscriptions, access } = setup();
      access.currentSubscription.mockResolvedValue({ ...current, status });

      await expect(service.cancel('u1')).rejects.toBeInstanceOf(BadRequestException);
      // Uma flag gravada numa tentativa `pending` sobreviveria ao pagamento.
      expect(subscriptions.scheduleCancellation).not.toHaveBeenCalled();
      expect(provider.cancelSubscription).not.toHaveBeenCalled();
    },
  );

  it('lança quando não há assinatura', async () => {
    const { service } = setup();

    await expect(service.cancel('u1')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('BillingService.cancel com pedido de reembolso', () => {
  const sub = {
    id: 's1',
    status: 'active',
    plan: PLAN,
    provider: 'asaas',
    providerSubscriptionId: 'sub_asaas',
    cancelAtPeriodEnd: false,
  };

  function withRefund(refund: Record<string, unknown> | null) {
    const ctx = setup();
    ctx.access.currentSubscription.mockResolvedValue(sub);
    ctx.refunds.stateFor.mockResolvedValue(refund);
    return ctx;
  }

  const eligible = {
    paymentId: 'pay-1',
    daysLeft: 4,
    automatic: true,
    requested: false,
    confirmed: false,
  };

  it('cancela a renovação e só então pede o estorno', async () => {
    const { service, provider, refunds, subscriptions } = withRefund(eligible);

    await service.cancel('u1', { refund: true });

    expect(subscriptions.scheduleCancellation).toHaveBeenCalledWith('s1', 'user');
    expect(refunds.request).toHaveBeenCalledWith('u1', 'pay-1');
    expect(order(provider.cancelSubscription)).toBeLessThan(order(refunds.request));
  });

  it('sem pedir reembolso, não estorna mesmo com direito', async () => {
    const { service, refunds } = withRefund(eligible);
    await service.cancel('u1');
    expect(refunds.request).not.toHaveBeenCalled();
  });

  it('já pedido (outra aba ou /ops): cancela a renovação e não pede de novo', async () => {
    const { service, refunds, subscriptions } = withRefund({
      ...eligible,
      automatic: false,
      requested: true,
    });

    await service.cancel('u1', { refund: true });

    expect(subscriptions.scheduleCancellation).toHaveBeenCalled();
    expect(refunds.request).not.toHaveBeenCalled();
  });

  it.each([
    ['sem direito', null],
    ['limite da conta já usado', { ...eligible, automatic: false }],
  ])('%s: 409 e nada é cancelado', async (_nome, refund) => {
    const { service, provider, refunds, subscriptions } = withRefund(refund);

    await expect(service.cancel('u1', { refund: true })).rejects.toBeInstanceOf(ConflictException);

    expect(subscriptions.scheduleCancellation).not.toHaveBeenCalled();
    expect(provider.cancelSubscription).not.toHaveBeenCalled();
    expect(refunds.request).not.toHaveBeenCalled();
  });

  it.each([
    [
      'PSP sem resposta',
      new PaymentProviderError('unavailable', 'timeout'),
      ServiceUnavailableException,
      'A renovação foi cancelada, mas ainda não conseguimos confirmar o pedido de reembolso.',
    ],
    [
      'PSP recusou',
      new PaymentProviderError('validation', 'recusado'),
      BadGatewayException,
      'A renovação foi cancelada, mas o pedido de reembolso não foi aceito.',
    ],
    [
      'falha nossa antes do PSP',
      new Error('banco'),
      ServiceUnavailableException,
      'A renovação foi cancelada, mas não conseguimos pedir o reembolso agora.',
    ],
    [
      'o direito sumiu entre a tela e o clique',
      new ConflictException('x'),
      ConflictException,
      'A renovação foi cancelada. O reembolso automático não está disponível',
    ],
  ])('%s: a renovação fica cancelada e a mensagem diz isso', async (_nome, erro, tipo, texto) => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, refunds, subscriptions } = withRefund(eligible);
    refunds.request.mockRejectedValue(erro);

    const result = service.cancel('u1', { refund: true });

    await expect(result).rejects.toBeInstanceOf(tipo);
    await expect(result).rejects.toThrow(texto);
    expect(subscriptions.scheduleCancellation).toHaveBeenCalled();
  });

  it('quem já tinha só cancelado pode pedir o dinheiro depois, sem regravar a intenção', async () => {
    const { service, access, refunds, subscriptions } = withRefund(eligible);
    access.currentSubscription.mockResolvedValue({ ...sub, cancelAtPeriodEnd: true });

    await service.cancel('u1', { refund: true });

    expect(subscriptions.scheduleCancellation).not.toHaveBeenCalled();
    expect(refunds.request).toHaveBeenCalledWith('u1', 'pay-1');
  });
});
