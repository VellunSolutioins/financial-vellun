import { JwtService } from '@nestjs/jwt';

import { FinancialEnv, createFinancialEnv, integration } from '../../test/financial-test-env';
import { SecurityEventsService } from '../security-events/security-events.service';
import { SessionService } from './session.service';

const DAY = 24 * 60 * 60 * 1000;

/**
 * Retenção de `user_sessions` (docs/011-retencao-e-backups.md): sessões
 * encerradas há mais de 30 dias somem; ativas e encerradas há pouco ficam.
 */
integration('limpeza das sessões encerradas (PostgreSQL)', () => {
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

  it('apaga só as sessões revogadas ou vencidas há mais de 30 dias', async () => {
    const userId = await env.createUser();
    const now = new Date();
    const at = (days: number) => new Date(now.getTime() + days * DAY);
    const session = (data: { expiresAt: Date; revokedAt?: Date }) =>
      env.prisma.userSession.create({
        data: {
          userId,
          refreshTokenHash: `hash-${Math.random()}`,
          absoluteExpiresAt: at(30),
          ...data,
        },
      });

    const active = await session({ expiresAt: at(5) });
    const expiredRecently = await session({ expiresAt: at(-10) });
    const expiredLongAgo = await session({ expiresAt: at(-40) });
    const revokedRecently = await session({ expiresAt: at(5), revokedAt: at(-10) });
    const revokedLongAgo = await session({ expiresAt: at(5), revokedAt: at(-40) });

    const removed = await sessions.purgeEnded(now);

    const left = await env.prisma.userSession.findMany({ where: { userId }, select: { id: true } });
    expect(left.map((s) => s.id).sort()).toEqual(
      [active.id, expiredRecently.id, revokedRecently.id].sort(),
    );
    // Outras contas do banco de teste podem ter sessões antigas: pelo menos as duas daqui.
    expect(removed).toBeGreaterThanOrEqual(2);
    expect(left.map((s) => s.id)).not.toContain(expiredLongAgo.id);
    expect(left.map((s) => s.id)).not.toContain(revokedLongAgo.id);
  });

  it('apaga os eventos de login com mais de 30 dias e mantém o resto da trilha', async () => {
    const userId = await env.createUser();
    const securityEvents = new SecurityEventsService(env.prisma as any);
    const now = new Date();
    const event = (type: string, daysAgo: number) =>
      env.prisma.userSecurityEvent.create({
        data: {
          userId,
          type,
          ip: '203.0.113.1',
          createdAt: new Date(now.getTime() - daysAgo * DAY),
        },
      });

    const oldLogin = await event('login', 40);
    const oldFailure = await event('login_failed', 40);
    const recentLogin = await event('login', 10);
    const oldPasswordChange = await event('password_changed', 40);
    const oldReuse = await event('session_reuse_detected', 40);

    // O trigger append-only recusa UPDATE e TRUNCATE, não DELETE: a retenção passa.
    const removed = await securityEvents.purgeAccessEvents(now);

    const left = await env.prisma.userSecurityEvent.findMany({
      where: { userId },
      select: { id: true },
    });
    expect(left.map((e) => e.id).sort()).toEqual(
      [recentLogin.id, oldPasswordChange.id, oldReuse.id].sort(),
    );
    expect(removed).toBeGreaterThanOrEqual(2);
    expect(left.map((e) => e.id)).not.toContain(oldLogin.id);
    expect(left.map((e) => e.id)).not.toContain(oldFailure.id);
  });
});
