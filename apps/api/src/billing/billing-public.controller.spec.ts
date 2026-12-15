import { Prisma } from '@prisma/client';

import { BillingPublicController } from './billing-public.controller';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';

/** Plano como o banco devolve: com tudo o que a página pública NÃO deve ver. */
function plan(overrides: Record<string, unknown>) {
  return {
    id: 'plan_1',
    code: 'vellun-mensal',
    name: 'Zeloo Mensal',
    description: 'texto interno do plano',
    price: new Prisma.Decimal('49.9'),
    currency: 'BRL',
    interval: 'monthly',
    isActive: true,
    features: { web: true, whatsapp: true, ai: true },
    createdAt: new Date('2026-10-01T00:00:00Z'),
    updatedAt: new Date('2026-10-01T00:00:00Z'),
    ...overrides,
  };
}

function serviceWith(plans: unknown[]) {
  const subscriptions = { getActivePlans: jest.fn().mockResolvedValue(plans) };
  const service = new BillingService(
    {} as any,
    {} as any,
    subscriptions as any,
    {} as any,
    {} as any,
    {} as any,
  );
  return { service, subscriptions };
}

describe('BillingService.listPublicPlans', () => {
  it('devolve só nome, preço, moeda e ciclo, sem id, código, descrição nem recursos', async () => {
    const { service } = serviceWith([plan({})]);

    const [view] = await service.listPublicPlans();

    expect(view).toEqual({
      name: 'Zeloo Mensal',
      price: '49.90',
      currency: 'BRL',
      interval: 'monthly',
    });
  });

  it('o preço sai sempre com duas casas, também o de valor inteiro', async () => {
    const { service } = serviceWith([
      plan({ price: new Prisma.Decimal('49.9') }),
      plan({ name: 'Zeloo Anual', interval: 'annual', price: new Prisma.Decimal('499') }),
    ]);

    const views = await service.listPublicPlans();

    expect(views.map((v) => v.price)).toEqual(['49.90', '499.00']);
  });

  it('usa a mesma lista que a tela de assinatura oferece (planos ativos)', async () => {
    const { service, subscriptions } = serviceWith([]);

    await service.listPublicPlans();

    // A fonte é `getActivePlans`: é ela que filtra `isActive`. Plano oculto
    // nunca chega aos Termos porque nunca chega a esta função.
    expect(subscriptions.getActivePlans).toHaveBeenCalledTimes(1);
  });
});

describe('BillingPublicController', () => {
  // Quem lê os Termos pode nem ter conta. Estes testes travam a regressão de
  // alguém colocar um guard na classe "por consistência" com o BillingController.
  const GUARDS = '__guards__';
  const HEADERS = '__headers__';

  it('não exige login, nem na classe nem na rota', () => {
    expect(Reflect.getMetadata(GUARDS, BillingPublicController)).toBeUndefined();
    expect(
      Reflect.getMetadata(GUARDS, BillingPublicController.prototype.listPublicPlans),
    ).toBeUndefined();
  });

  it('o controller de billing logado continua exigindo login (o contraste que dá sentido ao teste acima)', () => {
    expect(Reflect.getMetadata(GUARDS, BillingController)).toHaveLength(1);
  });

  it('a resposta pode ser guardada em cache por cinco minutos', () => {
    const headers = Reflect.getMetadata(
      HEADERS,
      BillingPublicController.prototype.listPublicPlans,
    ) as Array<{ name: string; value: string }>;

    expect(headers).toContainEqual({ name: 'Cache-Control', value: 'public, max-age=300' });
  });
});
