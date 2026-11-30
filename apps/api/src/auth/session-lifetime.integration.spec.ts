import { JwtService } from '@nestjs/jwt';

import { FinancialEnv, createFinancialEnv, integration } from '../../test/financial-test-env';
import { SESSION_LIFETIMES, SessionService } from './session.service';

const HOUR = 60 * 60 * 1000;

/**
 * "Manter conectado" no PostgreSQL: a sessão curta cai depois de 2 h sem uso,
 * a persistente segue renovando, e a coluna nasce `true` para sessões antigas.
 */
integration('prazos da sessão com e sem "Manter conectado" (PostgreSQL)', () => {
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

  /** Adianta o relógio da sessão: o último uso (a última renovação) foi há `hours` horas. */
  async function idleFor(userId: string, hours: number) {
    const session = await env.prisma.userSession.findFirstOrThrow({ where: { userId } });
    const lastUse = Date.now() - hours * HOUR;
    const { idleMs } = session.persistent
      ? SESSION_LIFETIMES.persistent
      : SESSION_LIFETIMES.browser;
    await env.prisma.userSession.update({
      where: { id: session.id },
      data: { lastUsedAt: new Date(lastUse), expiresAt: new Date(lastUse + idleMs) },
    });
  }

  it('sem a opção, 3 h sem uso encerram a sessão', async () => {
    const userId = await env.createUser();
    const tokens = await sessions.createSession(userId);

    await idleFor(userId, 3);

    await expect(sessions.refresh(tokens.refreshToken!)).rejects.toThrow('Sessão encerrada');
  });

  it('sem a opção, 1 h sem uso ainda renova', async () => {
    const userId = await env.createUser();
    const tokens = await sessions.createSession(userId);

    await idleFor(userId, 1);

    await expect(sessions.refresh(tokens.refreshToken!)).resolves.toMatchObject({
      persistent: false,
    });
  });

  it('com a opção, dias sem uso ainda renovam', async () => {
    const userId = await env.createUser();
    const tokens = await sessions.createSession(userId, {}, { persistent: true });

    await idleFor(userId, 72);

    await expect(sessions.refresh(tokens.refreshToken!)).resolves.toMatchObject({
      persistent: true,
    });
  });

  it('sessão gravada sem informar o tipo (anterior à opção) é persistente', async () => {
    const userId = await env.createUser();
    const session = await env.prisma.userSession.create({
      data: {
        userId,
        refreshTokenHash: `hash-${Math.random()}`,
        expiresAt: new Date(Date.now() + HOUR),
        absoluteExpiresAt: new Date(Date.now() + HOUR),
      },
    });
    expect(session.persistent).toBe(true);
  });
});
