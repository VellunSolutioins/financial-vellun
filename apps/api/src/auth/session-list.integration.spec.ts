import { JwtService } from '@nestjs/jwt';

import { FinancialEnv, createFinancialEnv, integration } from '../../test/financial-test-env';
import { SessionService } from './session.service';

const HOUR = 60 * 60 * 1000;

/** Lista de aparelhos em "Minha Conta" e o "desconectar" de um deles (PostgreSQL). */
integration('aparelhos conectados (PostgreSQL)', () => {
  let env: FinancialEnv;
  let sessions: SessionService;

  beforeAll(async () => {
    env = await createFinancialEnv();
    const config = {
      getOrThrow: (key: string) =>
        ({ JWT_SECRET: 'x'.repeat(32), JWT_REFRESH_SECRET: 'y'.repeat(32) })[key],
    };
    const securityEvents = { record: jest.fn() };
    sessions = new SessionService(
      env.prisma as any,
      new JwtService({}),
      config as any,
      securityEvents as any,
    );
  });

  afterAll(async () => {
    if (env) await env.close();
  });

  function session(userId: string, data: Record<string, unknown> = {}) {
    const now = Date.now();
    return env.prisma.userSession.create({
      data: {
        userId,
        refreshTokenHash: `hash-${Math.random()}`,
        expiresAt: new Date(now + HOUR),
        absoluteExpiresAt: new Date(now + 10 * HOUR),
        ...data,
      },
    });
  }

  it('lista só as ativas da conta, da usada mais recentemente para a mais antiga', async () => {
    const userId = await env.createUser();
    const other = await env.createUser();
    const older = await session(userId, { lastUsedAt: new Date(Date.now() - 3 * HOUR) });
    const newer = await session(userId, { lastUsedAt: new Date(Date.now() - HOUR) });
    await session(userId, { revokedAt: new Date() });
    await session(userId, { expiresAt: new Date(Date.now() - 1000) });
    await session(userId, { absoluteExpiresAt: new Date(Date.now() - 1000) });
    await session(other);

    const list = await sessions.listActive(userId);

    expect(list.map((s) => s.id)).toEqual([newer.id, older.id]);
  });

  it('desconecta só sessão da própria conta, e uma vez', async () => {
    const userId = await env.createUser();
    const other = await env.createUser();
    const mine = await session(userId);
    const theirs = await session(other);

    await expect(sessions.revokeOwnSession(userId, theirs.id)).resolves.toBe(false);
    await expect(sessions.revokeOwnSession(userId, mine.id)).resolves.toBe(true);
    await expect(sessions.revokeOwnSession(userId, mine.id)).resolves.toBe(false);

    const [after, untouched] = await Promise.all([
      env.prisma.userSession.findUniqueOrThrow({ where: { id: mine.id } }),
      env.prisma.userSession.findUniqueOrThrow({ where: { id: theirs.id } }),
    ]);
    expect(after.revokedAt).not.toBeNull();
    expect(untouched.revokedAt).toBeNull();
  });

  it('sessão que venceu entre a lista e o clique não conta como desconectada', async () => {
    const userId = await env.createUser();
    const idle = await session(userId, { expiresAt: new Date(Date.now() - 1000) });
    const capped = await session(userId, { absoluteExpiresAt: new Date(Date.now() - 1000) });

    await expect(sessions.revokeOwnSession(userId, idle.id)).resolves.toBe(false);
    await expect(sessions.revokeOwnSession(userId, capped.id)).resolves.toBe(false);
  });
});
