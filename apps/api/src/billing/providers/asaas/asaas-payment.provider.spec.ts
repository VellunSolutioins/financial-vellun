import { randomUUID } from 'node:crypto';

import { PaymentProviderError } from '../payment-provider.errors';
import { AsaasPaymentProvider } from './asaas-payment.provider';

const WEBHOOK_TOKEN = 'super-secret-webhook-token';

function makeProvider(overrides: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = {
    ASAAS_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
    ...overrides,
  };
  const config = { get: jest.fn((key: string) => values[key]) } as any;
  return new AsaasPaymentProvider(config);
}

const eventBody = JSON.stringify({
  id: 'evt_123',
  event: 'PAYMENT_RECEIVED',
  payment: { id: 'pay_1', status: 'RECEIVED', value: 49.9 },
});

describe('AsaasPaymentProvider.verifyWebhook', () => {
  it('aceita token válido no header e extrai evento', async () => {
    const provider = makeProvider();
    const result = await provider.verifyWebhook({
      rawBody: eventBody,
      headers: { 'asaas-access-token': WEBHOOK_TOKEN },
    });
    expect(result).toEqual({
      provider: 'asaas',
      providerEventId: 'evt_123',
      eventType: 'PAYMENT_RECEIVED',
      payload: expect.objectContaining({ id: 'evt_123', event: 'PAYMENT_RECEIVED' }),
    });
  });

  it('aceita token válido via signature e corpo em Buffer', async () => {
    const provider = makeProvider();
    const result = await provider.verifyWebhook({
      rawBody: Buffer.from(eventBody),
      signature: WEBHOOK_TOKEN,
    });
    expect(result.providerEventId).toBe('evt_123');
  });

  it('rejeita token inválido', async () => {
    const provider = makeProvider();
    await expect(
      provider.verifyWebhook({ rawBody: eventBody, headers: { 'asaas-access-token': 'wrong' } }),
    ).rejects.toMatchObject({ name: 'PaymentProviderError', kind: 'unauthorized' });
  });

  it('rejeita quando token não é configurado', async () => {
    const provider = makeProvider({ ASAAS_WEBHOOK_TOKEN: undefined });
    await expect(
      provider.verifyWebhook({ rawBody: eventBody, signature: WEBHOOK_TOKEN }),
    ).rejects.toMatchObject({ name: 'PaymentProviderError', kind: 'unavailable' });
  });

  it('rejeita corpo que não é JSON', async () => {
    const provider = makeProvider();
    await expect(
      provider.verifyWebhook({
        rawBody: 'não-json',
        headers: { 'asaas-access-token': WEBHOOK_TOKEN },
      }),
    ).rejects.toMatchObject({ name: 'PaymentProviderError', kind: 'unauthorized' });
  });

  it('rejeita payload sem id/event', async () => {
    const provider = makeProvider();
    await expect(
      provider.verifyWebhook({
        rawBody: JSON.stringify({ foo: 'bar' }),
        headers: { 'asaas-access-token': WEBHOOK_TOKEN },
      }),
    ).rejects.toMatchObject({ name: 'PaymentProviderError', kind: 'unauthorized' });
  });
});

describe('AsaasPaymentProvider — configuração e stubs', () => {
  it('chamadas HTTP falham com erro claro quando credenciais ausentes', async () => {
    const provider = makeProvider({ ASAAS_API_URL: undefined, ASAAS_API_KEY: undefined });
    await expect(provider.getSubscription('sub_1')).rejects.toMatchObject({
      name: 'PaymentProviderError',
      kind: 'unavailable',
    });
  });
});

describe('AsaasPaymentProvider — chamadas ao Asaas', () => {
  // Valor qualquer, gerado na hora: o cliente HTTP só o repassa no header.
  const API = { ASAAS_API_URL: 'https://asaas.test/v3', ASAAS_API_KEY: randomUUID() };

  function mockFetch(status: number, body: unknown) {
    return jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify(body), { status }));
  }

  afterEach(() => jest.restoreAllMocks());

  describe('createCustomer', () => {
    const input = { userId: 'u1', name: 'Fulano', email: 'f@x.com' };

    it('reusa o cliente já criado para o usuário, sem criar outro', async () => {
      const fetchMock = mockFetch(200, { data: [{ id: 'cus_existente' }] });

      const result = await makeProvider(API).createCustomer(input);

      expect(result).toEqual({ id: 'cus_existente' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe(
        'https://asaas.test/v3/customers?externalReference=u1&limit=10',
      );
    });

    it('passa pelo cliente removido e reusa o ativo que vem depois dele', async () => {
      mockFetch(200, { data: [{ id: 'cus_velho', deleted: true }, { id: 'cus_ativo' }] });

      expect(await makeProvider(API).createCustomer(input)).toEqual({ id: 'cus_ativo' });
    });

    it('cria quando não existe, ou quando o que existe foi removido', async () => {
      const fetchMock = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ data: [{ id: 'cus_velho', deleted: true }] })),
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'cus_novo' })));

      const result = await makeProvider(API).createCustomer(input);

      expect(result).toEqual({ id: 'cus_novo' });
      const [, init] = fetchMock.mock.calls[1];
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toMatchObject({ externalReference: 'u1' });
    });
  });

  it('createCheckout manda a referência da assinatura local e devolve id e vencimento', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-13T12:00:00Z') });
    const fetchMock = mockFetch(200, { id: 'chk_1', link: 'https://asaas.test/c/chk_1' });

    const result = await makeProvider(API).createCheckout({
      userId: 'u1',
      planCode: 'vellun-mensal',
      providerCustomerId: 'cus_1',
      interval: 'monthly',
      amount: '49.90',
      currency: 'BRL',
      successUrl: 'https://app/ok',
      cancelUrl: 'https://app/cancel',
      externalReference: 's_new',
    });
    jest.useRealTimers();

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
      externalReference: 's_new',
      minutesToExpire: 60,
    });
    expect(result).toEqual({
      checkoutUrl: 'https://asaas.test/c/chk_1',
      providerCheckoutId: 'chk_1',
      expiresAt: new Date('2026-10-13T13:00:00Z'),
    });
  });

  it('getPayment consulta a cobrança e devolve o estado e os vínculos dela', async () => {
    const fetchMock = mockFetch(200, {
      id: 'pay_1',
      status: 'OVERDUE',
      value: 49.9,
      dueDate: '2026-09-15',
      subscription: 'sub_1',
      customer: 'cus_1',
      checkoutSession: 'chk_1',
    });

    const result = await makeProvider(API).getPayment('pay_1');

    expect(fetchMock.mock.calls[0][0]).toBe('https://asaas.test/v3/payments/pay_1');
    expect(result).toMatchObject({
      id: 'pay_1',
      status: 'failed',
      providerSubscriptionId: 'sub_1',
      providerCustomerId: 'cus_1',
      providerCheckoutId: 'chk_1',
    });
  });

  it('listSubscriptionPayments pede mais que a página padrão de 10', async () => {
    const fetchMock = mockFetch(200, { data: [{ id: 'pay_1', status: 'PENDING', value: 49.9 }] });

    const result = await makeProvider(API).listSubscriptionPayments('sub_1');

    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://asaas.test/v3/subscriptions/sub_1/payments?limit=20',
    );
    expect(result).toHaveLength(1);
  });

  it('cancelSubscription trata assinatura já removida (404) como sucesso', async () => {
    mockFetch(404, { errors: [{ description: 'Assinatura não encontrada' }] });

    await expect(
      makeProvider(API).cancelSubscription({
        providerSubscriptionId: 'sub_1',
      }),
    ).resolves.toBeUndefined();
  });

  it('deleteCustomer remove o cliente pelo id', async () => {
    const fetchMock = mockFetch(200, { deleted: true, id: 'cus_1' });

    await expect(makeProvider(API).deleteCustomer('cus_1')).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://asaas.test/v3/customers/cus_1');
    expect((init as RequestInit).method).toBe('DELETE');
  });

  it('deleteCustomer trata cliente já removido (404) como sucesso', async () => {
    mockFetch(404, { errors: [{ description: 'Cliente não encontrado' }] });
    await expect(makeProvider(API).deleteCustomer('cus_1')).resolves.toBeUndefined();
  });

  it('deleteCustomer propaga os demais erros', async () => {
    mockFetch(500, { errors: [{ description: 'erro interno' }] });
    await expect(makeProvider(API).deleteCustomer('cus_1')).rejects.toMatchObject({
      name: 'AsaasApiError',
      status: 500,
    });
  });

  it('cancelSubscription propaga os demais erros', async () => {
    mockFetch(500, { errors: [{ description: 'erro interno' }] });

    await expect(
      makeProvider(API).cancelSubscription({
        providerSubscriptionId: 'sub_1',
      }),
    ).rejects.toMatchObject({ name: 'AsaasApiError', status: 500 });
  });
});

describe('AsaasPaymentProvider — falhas chegam ao domínio como PaymentProviderError', () => {
  const API = { ASAAS_API_URL: 'https://asaas.test/v3', ASAAS_API_KEY: randomUUID() };

  afterEach(() => jest.restoreAllMocks());

  it.each([
    [404, 'not_found'],
    [401, 'unavailable'], // a NOSSA chave foi recusada: configuração
    [429, 'unavailable'], // limite de requisições: os dados estão certos
    [500, 'unavailable'],
  ])('HTTP %s vira %s', async (status, kind) => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ errors: [] }), { status }));

    const error = await makeProvider(API)
      .getPayment('pay_1')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PaymentProviderError);
    expect(error).toMatchObject({ kind });
  });

  it('dados recusados viram validation, com a descrição do Asaas para o usuário', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(
          JSON.stringify({ errors: [{ description: 'O CPF/CNPJ informado é inválido.' }] }),
          { status: 400 },
        ),
      );

    await expect(
      makeProvider(API).createCustomer({ userId: 'u1', name: 'Fulano', email: 'f@x.com' }),
    ).rejects.toMatchObject({
      name: 'PaymentProviderError',
      kind: 'validation',
      message: 'O CPF/CNPJ informado é inválido.',
      userFacing: true,
    });
  });

  it('rede fora do ar vira unavailable', async () => {
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));

    await expect(
      makeProvider(API).cancelSubscription({ providerSubscriptionId: 'sub_1' }),
    ).rejects.toMatchObject({
      name: 'PaymentProviderError',
      kind: 'unavailable',
    });
  });

  it('declara o nome e o que exige do cadastro', () => {
    const provider = makeProvider();
    expect(provider.name).toBe('asaas');
    expect(provider.requiredCustomerFields).toEqual([
      'document',
      'phone',
      'postalCode',
      'street',
      'addressNumber',
      'neighborhood',
    ]);
  });
});

describe('AsaasPaymentProvider.today (fuso de cobrança)', () => {
  afterEach(() => jest.useRealTimers());

  it('usa a data no fuso do Brasil, não em UTC (noite no Brasil = dia seguinte em UTC)', () => {
    // 2026-07-01T02:30:00Z = 2026-06-30 23:30 em America/Sao_Paulo (UTC-3).
    jest.useFakeTimers().setSystemTime(new Date('2026-07-01T02:30:00Z'));
    const provider = makeProvider() as unknown as { today: () => string };
    expect(provider.today()).toBe('2026-06-30');
  });
});
