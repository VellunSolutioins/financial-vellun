import {
  FinancialEnv,
  createFinancialEnv,
  dayFromToday,
  integration,
} from '../../test/financial-test-env';

/**
 * Total do dia na listagem de Lançamentos: vem da API e soma o dia inteiro com
 * os filtros da tela, não só a página. Um dia dividido entre duas páginas tem
 * o mesmo total nas duas (antes, cada página mostrava só a sua parte).
 */
integration('total do dia na listagem de lançamentos (PostgreSQL)', () => {
  let env: FinancialEnv;
  let userId: string;
  const day = dayFromToday(-1);
  const otherDay = dayFromToday(-2);
  const period = { periodStart: otherDay, periodEnd: day };

  beforeAll(async () => {
    env = await createFinancialEnv();
    userId = await env.createUser();
  });

  afterAll(async () => {
    if (env) await env.close();
  });

  it('o mesmo total do dia em todas as páginas, sem cancelados', async () => {
    const checking = await env.account(userId, 0);
    const entry = (type: 'income' | 'expense', amount: number, transactionDate = day) =>
      env.transactions.create(userId, {
        accountId: checking,
        type,
        amount,
        description: `${type} ${amount}`,
        transactionDate,
      });

    await entry('income', 1000);
    await entry('expense', 120.5);
    await entry('expense', 79.5);
    const cancelled = await entry('expense', 999);
    await env.transactions.remove(userId, cancelled.id);
    await entry('expense', 40, otherDay);

    const list = (page: number) =>
      env.transactions.findAll(userId, {
        ...period,
        page,
        limit: 2,
        sortBy: 'transactionDate',
        order: 'desc',
      });

    // 1000 − 120,50 − 79,50 = 800, com o cancelado de fora.
    const first = await list(1);
    expect(first.data.map((t) => t.transactionDate.toISOString().slice(0, 10))).toEqual([day, day]);
    expect(first.dayTotals).toEqual({ [day]: 800 });

    // Quatro linhas no dia (o cancelado aparece na lista): a página 2 é o
    // resto dele, com o mesmo total; a 3, o outro dia.
    const second = await list(2);
    expect(second.data).toHaveLength(2);
    expect(second.dayTotals[day]).toBe(800);

    const third = await list(3);
    expect(third.dayTotals).toEqual({ [otherDay]: -40 });
  });

  it('respeita os filtros da tela', async () => {
    const onlyExpenses = await env.transactions.findAll(userId, {
      ...period,
      type: 'expense',
      page: 1,
      limit: 10,
      sortBy: 'transactionDate',
      order: 'desc',
    });
    expect(onlyExpenses.dayTotals).toEqual({ [day]: -200, [otherDay]: -40 });
  });
});
