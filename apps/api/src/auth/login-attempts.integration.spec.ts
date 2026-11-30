import { randomUUID } from 'node:crypto';

import { RedisService } from '../redis/redis.service';
import { LOGIN_MAX_FAILURES, LoginAttemptsService } from './login-attempts.service';

/**
 * Limite de login por e-mail no Redis de verdade, compartilhado entre réplicas.
 * Roda com `LOGIN_ATTEMPTS_TEST_REDIS_URL` (ex.: o Redis do `pnpm db:up`).
 */
const redisUrl = process.env.LOGIN_ATTEMPTS_TEST_REDIS_URL;
const redisIntegration = redisUrl ? describe : describe.skip;

redisIntegration('limite de login por e-mail (Redis)', () => {
  let redis: RedisService;

  beforeAll(async () => {
    redis = new RedisService({ get: () => redisUrl } as any);
    // Sem fila offline, comando antes da conexão falha (e o serviço cai para a memória).
    const client = redis.client!;
    if (client.status !== 'ready') await new Promise((resolve) => client.once('ready', resolve));
  });

  afterAll(() => redis.onModuleDestroy());

  it('duas réplicas somam as tentativas; a sexta é recusada nas duas', async () => {
    const email = `${randomUUID()}@example.test`;
    const replicaA = new LoginAttemptsService(redis);
    const replicaB = new LoginAttemptsService(redis);

    for (let i = 1; i <= LOGIN_MAX_FAILURES; i++) {
      const replica = i % 2 ? replicaA : replicaB;
      await expect(replica.consume(email)).resolves.toMatchObject({ attempt: i });
    }

    const sixth = await replicaA.consume(email);
    expect(sixth.attempt).toBe(LOGIN_MAX_FAILURES + 1);
    expect(sixth.retryAfterMs).toBeGreaterThan(14 * 60_000);

    await replicaB.clear(email);
    await expect(replicaA.consume(email)).resolves.toMatchObject({ attempt: 1 });
    await replicaA.clear(email);
  });

  it('rajada simultânea: cada tentativa recebe um número diferente', async () => {
    const email = `${randomUUID()}@example.test`;
    const replicas = [new LoginAttemptsService(redis), new LoginAttemptsService(redis)];

    const burst = await Promise.all(
      Array.from({ length: 12 }, (_, i) => replicas[i % 2].consume(email)),
    );

    const numbers = burst.map((b) => b.attempt).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    // Só as 5 primeiras seguem para a comparação da senha.
    expect(numbers.filter((n) => n <= LOGIN_MAX_FAILURES)).toHaveLength(LOGIN_MAX_FAILURES);
    await replicas[0].clear(email);
  });
});
