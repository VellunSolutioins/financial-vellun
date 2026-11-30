import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  SESSION_LIFETIMES,
  SessionService,
  assertSessionSecrets,
} from './session.service';

interface SessionRow {
  id: string;
  userId: string;
  refreshTokenHash: string;
  previousTokenHash: string | null;
  rotatedAt: Date | null;
  lastUsedAt: Date;
  expiresAt: Date;
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
  persistent: boolean;
}

/**
 * Prisma falso só com o que o serviço usa de `userSession`. O `updateMany`
 * respeita o `where` como o banco: é ele que torna a rotação condicional.
 */
function createPrismaFake() {
  const rows = new Map<string, SessionRow>();
  let seq = 0;
  const user = { id: 'user-1', email: 'joao@example.com', name: 'Joao' };

  const matches = (row: SessionRow, where: Record<string, any>) =>
    Object.entries(where).every(([key, expected]) => {
      const value = (row as any)[key];
      if (expected && typeof expected === 'object' && 'not' in expected) {
        return value !== expected.not;
      }
      return value === expected;
    });

  const userSession = {
    create: jest.fn(async ({ data }: { data: Partial<SessionRow> }) => {
      const row: SessionRow = {
        id: `session-${++seq}`,
        previousTokenHash: null,
        rotatedAt: null,
        revokedAt: null,
        lastUsedAt: new Date(),
        ...(data as SessionRow),
      };
      rows.set(row.id, row);
      return row;
    }),
    findUnique: jest.fn(async ({ where, include }: any) => {
      const row = rows.get(where.id);
      if (!row) return null;
      return include?.user ? { ...row, user } : { ...row };
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      let count = 0;
      for (const row of rows.values()) {
        if (matches(row, where)) {
          Object.assign(row, data);
          count++;
        }
      }
      return { count };
    }),
    // Só o formato usado por `purgeEnded`: OR de `revokedAt`/`expiresAt` com `lt`.
    deleteMany: jest.fn(async ({ where }: any) => {
      let count = 0;
      for (const row of [...rows.values()]) {
        const hit = (where.OR as Array<Record<string, { lt: Date }>>).some((cond) =>
          Object.entries(cond).some(([key, { lt }]) => {
            const value = (row as any)[key] as Date | null;
            return value !== null && value.getTime() < lt.getTime();
          }),
        );
        if (hit) {
          rows.delete(row.id);
          count++;
        }
      }
      return { count };
    }),
  };

  return { rows, prisma: { userSession } };
}

function createService() {
  const { rows, prisma } = createPrismaFake();
  const config = {
    getOrThrow: (key: string) =>
      ({ JWT_SECRET: 'x'.repeat(32), JWT_REFRESH_SECRET: 'y'.repeat(32) })[key],
  };
  const jwt = new JwtService({});
  const securityEvents = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new SessionService(prisma as any, jwt, config as any, securityEvents as any);
  return { service, rows, jwt, securityEvents };
}

const DAY = 24 * 60 * 60 * 1000;

describe('SessionService', () => {
  it('login cria sessão e o access token é aceito', async () => {
    const { service, jwt } = createService();

    const tokens = await service.createSession('user-1', { userAgent: 'jest', ip: '::1' });
    const payload = jwt.decode(tokens.accessToken) as Record<string, unknown>;

    const user = await service.validateAccess(payload);
    expect(user.id).toBe('user-1');
    expect(user.sessionId).toBe(payload.sid);
  });

  it('logout revoga a sessão e o access token deixa de valer', async () => {
    const { service, jwt } = createService();
    const tokens = await service.createSession('user-1');
    const payload = jwt.decode(tokens.accessToken) as { sid: string };

    await service.revokeSession(payload.sid);

    await expect(service.validateAccess(payload as any)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('recusa token sem sessão (emitido antes desta versão)', async () => {
    const { service } = createService();
    await expect(service.validateAccess({ sub: 'user-1' } as any)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('refresh gira o token: o novo funciona e o antigo não', async () => {
    const { service, rows, securityEvents } = createService();
    const first = await service.createSession('user-1');

    const second = await service.refresh(first.refreshToken!);
    expect(second.refreshToken).toBeTruthy();
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(securityEvents.record).not.toHaveBeenCalled();

    // Passada a janela de tolerância, o token antigo é reutilização.
    const [row] = rows.values();
    row.rotatedAt = new Date(Date.now() - 5 * 60 * 1000);

    await expect(
      service.refresh(first.refreshToken!, { ip: '203.0.113.9', userAgent: 'curl' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(row.revokedAt).not.toBeNull();
    // A reutilização fica na trilha da conta, com a origem de quem a tentou.
    expect(securityEvents.record).toHaveBeenCalledWith('user-1', 'session_reuse_detected', {
      ip: '203.0.113.9',
      userAgent: 'curl',
      metadata: { sessionId: row.id },
    });
    // A reutilização derruba a sessão inteira, inclusive o token legítimo.
    await expect(service.refresh(second.refreshToken!)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('duas abas renovando juntas não derrubam a sessão', async () => {
    const { service, rows, securityEvents } = createService();
    const first = await service.createSession('user-1');

    await service.refresh(first.refreshToken!);
    const concurrent = await service.refresh(first.refreshToken!);

    expect(concurrent.accessToken).toBeTruthy();
    expect(concurrent.refreshToken).toBeNull();
    const [row] = rows.values();
    expect(row.revokedAt).toBeNull();
    // A janela de tolerância não é reuso: nada na trilha.
    expect(securityEvents.record).not.toHaveBeenCalled();
  });

  it('purgeEnded apaga só as sessões encerradas há mais de 30 dias', async () => {
    const { service, rows } = createService();
    const now = new Date('2026-12-01T12:00:00Z');
    const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * DAY);
    const make = async (patch: Partial<{ expiresAt: Date; revokedAt: Date | null }>) => {
      await service.createSession('user-1');
      const row = [...rows.values()].at(-1)!;
      Object.assign(row, { expiresAt: new Date(now.getTime() + DAY), ...patch });
      return row.id;
    };

    const active = await make({});
    const expiredRecently = await make({ expiresAt: at(10) });
    const expiredLongAgo = await make({ expiresAt: at(40) });
    const revokedRecently = await make({ revokedAt: at(10) });
    const revokedLongAgo = await make({ revokedAt: at(40) });

    await expect(service.purgeEnded(now)).resolves.toBe(2);
    expect([...rows.keys()].sort()).toEqual([active, expiredRecently, revokedRecently].sort());
    expect(rows.has(expiredLongAgo)).toBe(false);
    expect(rows.has(revokedLongAgo)).toBe(false);
  });

  it('não renova depois do prazo absoluto', async () => {
    const { service, rows } = createService();
    const tokens = await service.createSession('user-1');
    const [row] = rows.values();
    row.absoluteExpiresAt = new Date(Date.now() - 1000);

    await expect(service.refresh(tokens.refreshToken!)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('recusa access token apresentado como refresh', async () => {
    const { service } = createService();
    const tokens = await service.createSession('user-1');

    await expect(service.refresh(tokens.accessToken)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('revokeAllForUser preserva só a sessão indicada', async () => {
    const { service, jwt } = createService();
    const a = await service.createSession('user-1');
    const b = await service.createSession('user-1');
    const keep = (jwt.decode(a.accessToken) as { sid: string }).sid;

    const count = await service.revokeAllForUser('user-1', keep);

    expect(count).toBe(1);
    await expect(service.validateAccess(jwt.decode(a.accessToken) as any)).resolves.toBeTruthy();
    await expect(service.validateAccess(jwt.decode(b.accessToken) as any)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  describe('"Manter conectado"', () => {
    const HOUR = 60 * 60 * 1000;
    const near = (date: Date, expected: number) =>
      expect(Math.abs(date.getTime() - expected)).toBeLessThan(5_000);
    const cookieOptions = (res: { cookie: jest.Mock }, name: string) =>
      res.cookie.mock.calls.find(([n]) => n === name)![2];

    it('sem a opção, a sessão dura 2 h sem uso e 12 h no máximo', async () => {
      const { service, rows } = createService();
      const before = Date.now();

      const tokens = await service.createSession('user-1');

      const [row] = rows.values();
      expect(tokens.persistent).toBe(false);
      expect(row.persistent).toBe(false);
      near(row.expiresAt, before + 2 * HOUR);
      near(row.absoluteExpiresAt, before + 12 * HOUR);
    });

    it('com a opção, 7 dias sem uso e 30 no máximo (como antes)', async () => {
      const { service, rows } = createService();
      const before = Date.now();

      const tokens = await service.createSession('user-1', {}, { persistent: true });

      const [row] = rows.values();
      expect(tokens.persistent).toBe(true);
      near(row.expiresAt, before + SESSION_LIFETIMES.persistent.idleMs);
      near(row.absoluteExpiresAt, before + 30 * DAY);
    });

    it('renovar estende pelo prazo do tipo, sem passar do máximo', async () => {
      const { service, rows } = createService();
      const first = await service.createSession('user-1');
      const [row] = rows.values();
      // Faltando 1 h para o máximo de 12 h: a renovação não dá as 2 h inteiras.
      row.absoluteExpiresAt = new Date(Date.now() + HOUR);

      const renewed = await service.refresh(first.refreshToken!);

      expect(renewed.persistent).toBe(false);
      expect(row.expiresAt.getTime()).toBe(row.absoluteExpiresAt.getTime());
    });

    it('a renovação de uma sessão persistente continua persistente', async () => {
      const { service, rows } = createService();
      const first = await service.createSession('user-1', {}, { persistent: true });
      const before = Date.now();

      const renewed = await service.refresh(first.refreshToken!);

      expect(renewed.persistent).toBe(true);
      near([...rows.values()][0].expiresAt, before + 7 * DAY);
      // Na janela de tolerância (outra aba), também.
      const concurrent = await service.refresh(first.refreshToken!);
      expect(concurrent).toMatchObject({ refreshToken: null, persistent: true });
    });

    it('sem a opção, os cookies são de sessão do navegador (sem maxAge)', () => {
      const { service } = createService();
      const res = { cookie: jest.fn(), clearCookie: jest.fn() };

      service.setAuthCookies(res as any, {
        accessToken: 'a',
        refreshToken: 'r',
        persistent: false,
      });

      expect(cookieOptions(res, ACCESS_COOKIE)).not.toHaveProperty('maxAge');
      expect(cookieOptions(res, REFRESH_COOKIE)).not.toHaveProperty('maxAge');
      expect(cookieOptions(res, REFRESH_COOKIE)).not.toHaveProperty('expires');
    });

    it('com a opção, os cookies sobrevivem ao fechar o navegador', () => {
      const { service } = createService();
      const res = { cookie: jest.fn(), clearCookie: jest.fn() };

      service.setAuthCookies(res as any, { accessToken: 'a', refreshToken: 'r', persistent: true });

      expect(cookieOptions(res, ACCESS_COOKIE).maxAge).toBe(15 * 60 * 1000);
      expect(cookieOptions(res, REFRESH_COOKIE).maxAge).toBe(7 * DAY);
    });
  });

  describe('cookies em produção', () => {
    const nodeEnv = process.env.NODE_ENV;
    const csrfDomain = process.env.CSRF_COOKIE_DOMAIN;

    afterEach(() => {
      process.env.NODE_ENV = nodeEnv;
      if (csrfDomain === undefined) delete process.env.CSRF_COOKIE_DOMAIN;
      else process.env.CSRF_COOKIE_DOMAIN = csrfDomain;
    });

    it('SameSite=Lax e Secure: site e API são o mesmo site', () => {
      process.env.NODE_ENV = 'production';
      const { service } = createService();

      expect(service.cookieOptions).toEqual({ httpOnly: true, sameSite: 'lax', secure: true });
    });

    it('só o csrf_token leva o domínio compartilhado; os de sessão ficam na API', () => {
      process.env.NODE_ENV = 'production';
      process.env.CSRF_COOKIE_DOMAIN = 'zeloo.app.br';
      const { service } = createService();
      const res = { cookie: jest.fn(), clearCookie: jest.fn() };

      service.setAuthCookies(res as any, { accessToken: 'a', refreshToken: 'r', persistent: true });

      const domainOf = (name: string) =>
        res.cookie.mock.calls.find(([n]) => n === name)![2].domain as string | undefined;
      expect(domainOf(ACCESS_COOKIE)).toBeUndefined();
      expect(domainOf(REFRESH_COOKIE)).toBeUndefined();
      expect(domainOf('csrf_token')).toBe('zeloo.app.br');
    });

    it('sair apaga o csrf_token com e sem o domínio', () => {
      process.env.CSRF_COOKIE_DOMAIN = 'zeloo.app.br';
      const { service } = createService();
      const res = { cookie: jest.fn(), clearCookie: jest.fn() };

      service.clearAuthCookies(res as any);

      const csrf = res.clearCookie.mock.calls.filter(([n]) => n === 'csrf_token');
      expect(csrf.map(([, options]) => options.domain)).toEqual([undefined, 'zeloo.app.br']);
    });
  });

  describe('segredos da sessão', () => {
    const strong = (c: string) => c.repeat(32);

    it('aceita segredos de 32+ caracteres e diferentes', () => {
      expect(() => assertSessionSecrets(strong('a'), strong('b'))).not.toThrow();
    });

    it('recusa segredo curto', () => {
      expect(() => assertSessionSecrets('curto', strong('b'))).toThrow(/JWT_SECRET/);
      expect(() => assertSessionSecrets(strong('a'), 'curto')).toThrow(/JWT_REFRESH_SECRET/);
    });

    it('recusa os dois iguais', () => {
      expect(() => assertSessionSecrets(strong('a'), strong('a'))).toThrow(/diferentes/);
    });

    it('a API não sobe com segredo fraco', () => {
      const config = {
        getOrThrow: (key: string) =>
          ({ JWT_SECRET: 'curto', JWT_REFRESH_SECRET: strong('y') })[key],
      };
      expect(
        () => new SessionService({} as any, new JwtService({}), config as any, {} as any),
      ).toThrow(/Segredos de sessão inválidos/);
    });
  });

  it('logout encontra a sessão mesmo com o access token expirado', async () => {
    const { service, jwt } = createService();
    const tokens = await service.createSession('user-1');
    const { sid } = jwt.decode(tokens.accessToken) as { sid: string };
    const expired = await jwt.signAsync(
      { sub: 'user-1', sid, typ: 'access', exp: Math.floor(Date.now() / 1000) - 60 },
      { secret: 'x'.repeat(32) },
    );

    const found = await service.sessionIdFromRequest({ cookies: { access_token: expired } } as any);
    expect(found).toBe(sid);
  });
});
