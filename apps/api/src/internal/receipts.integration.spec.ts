import { FinancialEnv, createFinancialEnv, integration } from '../../test/financial-test-env';
import { AiRetentionService, CONTEUDO_EXPURGADO } from './ai-retention.service';
import { InternalService } from './internal.service';

const DAY = 24 * 60 * 60 * 1000;

/**
 * Comprovantes lidos pelo agente (docs/plans/021), contra o PostgreSQL:
 * a retenção apaga a leitura (dados de terceiros) e o comprovante repetido só
 * conta enquanto o lançamento existe.
 */
integration('comprovantes do agente (PostgreSQL)', () => {
  let env: FinancialEnv;
  let internal: InternalService;

  beforeAll(async () => {
    env = await createFinancialEnv();
    const access = {
      canUseProduct: jest.fn().mockResolvedValue({ allowed: true }),
      isEnforced: jest.fn().mockReturnValue(true),
    };
    const ledger = { syncTransactions: jest.fn().mockResolvedValue(undefined) };
    internal = new InternalService(env.prisma as any, {} as any, access as any, ledger as any);
  });

  afterAll(async () => {
    if (env) await env.close();
  });

  const receipt = { payer: { name: 'TERCEIRO EXEMPLO', document_masked: '***.111.222-**' } };

  it('a retenção tira a leitura do comprovante e mantém o lançamento extraído', async () => {
    const userId = await env.createUser();
    const extraction = (createdAt: Date) =>
      env.prisma.aiExtractedTransaction.create({
        data: {
          userId,
          rawInput: 'comprovante (imagem)',
          extractedPayload: { amount: 150, receipt },
          confidence: 0.9,
          createdAt,
        },
      });
    const old = await extraction(new Date(Date.now() - 100 * DAY));
    const recent = await extraction(new Date(Date.now() - 10 * DAY));

    const retention = new AiRetentionService(env.prisma as any, { get: () => '90' } as any);
    await retention.purgeExpired();

    const [oldAfter, recentAfter] = await Promise.all([
      env.prisma.aiExtractedTransaction.findUniqueOrThrow({ where: { id: old.id } }),
      env.prisma.aiExtractedTransaction.findUniqueOrThrow({ where: { id: recent.id } }),
    ]);
    expect(oldAfter.rawInput).toBe(CONTEUDO_EXPURGADO);
    expect(oldAfter.extractedPayload).toEqual({ amount: 150 });
    expect(recentAfter.extractedPayload).toEqual({ amount: 150, receipt });
  });

  it('comprovante repetido: só conta a extração confirmada com o lançamento ainda existente', async () => {
    const userId = await env.createUser();
    const accountId = await env.account(userId, 1000);
    const transaction = await env.transactions.create(userId, {
      accountId,
      description: 'Mercado',
      type: 'expense',
      amount: 47.5,
      transactionDate: '2026-11-12',
    });
    const base = {
      userId,
      rawInput: 'comprovante (imagem)',
      extractedPayload: { amount: 47.5 },
      confidence: 0.9,
      receiptRef: 'id:E123456789',
    };
    await env.prisma.aiExtractedTransaction.create({ data: { ...base, status: 'pending' } });
    await env.prisma.aiExtractedTransaction.create({
      data: { ...base, status: 'confirmed', transactionId: transaction.id },
    });

    await expect(internal.findLaunchedReceipt(userId, 'id:E123456789')).resolves.toMatchObject({
      transactionId: transaction.id,
      amount: 47.5,
      description: 'Mercado',
      transactionDate: '2026-11-12',
    });
    await expect(internal.findLaunchedReceipt(userId, 'id:OUTRO')).rejects.toThrow(
      'Comprovante não lançado',
    );

    // Lançamento excluído: mandar o comprovante de novo não é repetição.
    await env.prisma.transaction.delete({ where: { id: transaction.id } });
    await expect(internal.findLaunchedReceipt(userId, 'id:E123456789')).rejects.toThrow(
      'Comprovante não lançado',
    );
  });
});
