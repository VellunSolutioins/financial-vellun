import { SpendingGoalsService } from './spending-goals.service';

import type { PrismaService } from '../prisma/prisma.service';

describe('SpendingGoalsService (mês da meta)', () => {
  const groupBy = jest.fn().mockResolvedValue([]);
  const prisma = {
    spendingGoal: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: 'g1', categoryId: 'c1', amount: 500, category: { id: 'c1', name: 'Mercado' } },
        ]),
    },
    transaction: { groupBy },
  } as unknown as PrismaService;
  const service = new SpendingGoalsService(prisma);

  // Os testes rodam em UTC, como a produção (test/timezone-setup.ts).
  it('roda em UTC', () => {
    expect(new Date('2026-12-01T00:30:00Z').getMonth()).toBe(11);
  });

  afterEach(() => {
    jest.useRealTimers();
    groupBy.mockClear();
  });

  async function rangeAt(instant: string) {
    jest.useFakeTimers({ now: new Date(instant), doNotFake: ['nextTick', 'setImmediate'] });
    await service.findAll('u1');
    const where = groupBy.mock.calls[0][0].where;
    const range = where.OR[0].budgetDate;
    return { start: range.gte.toISOString(), end: range.lte.toISOString() };
  }

  it('às 21h30 do último dia do mês em São Paulo, ainda conta o mês que termina', async () => {
    // 01/12 00:30 UTC = 30/11 21:30 em São Paulo.
    expect(await rangeAt('2026-12-01T00:30:00Z')).toEqual({
      start: '2026-11-01T00:00:00.000Z',
      end: '2026-11-30T23:59:59.999Z',
    });
  });

  it('vira o mês à meia-noite de São Paulo', async () => {
    // 01/12 03:00 UTC = 01/12 00:00 em São Paulo.
    expect(await rangeAt('2026-12-01T03:00:00Z')).toEqual({
      start: '2026-12-01T00:00:00.000Z',
      end: '2026-12-31T23:59:59.999Z',
    });
  });
});
