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

  it('duas réplicas somam as falhas; a sexta tentativa é bloqueada nas duas', async () => {
    const email = `${randomUUID()}@example.test`;
    const replicaA = new LoginAttemptsService(redis);
    const replicaB = new LoginAttemptsService(redis);

    for (let i = 1; i <= LOGIN_MAX_FAILURES; i++) {
      const replica = i % 2 ? replicaA : replicaB;
      await expect(replica.recordFailure(email)).resolves.toBe(i);
    }

    await expect(replicaA.blockedFor(email)).resolves.toBeGreaterThan(14 * 60_000);
    await expect(replicaB.blockedFor(email)).resolves.toBeGreaterThan(14 * 60_000);

    await replicaB.clear(email);
    await expect(replicaA.blockedFor(email)).resolves.toBe(0);
  });
});
