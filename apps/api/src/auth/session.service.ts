import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma, User } from '@prisma/client';
import { CookieOptions, Request, Response } from 'express';

import { clearCsrfCookie, issueCsrfCookie } from '../common/csrf.util';
import { randomToken, safeEqual, sha256Hex } from '../common/crypto.util';
import { PrismaService } from '../prisma/prisma.service';
import { SecurityEventsService } from '../security-events/security-events.service';

export const ACCESS_COOKIE = 'access_token';
export const REFRESH_COOKIE = 'refresh_token';
/** O refresh token só viaja para a rota que o consome. */
export const REFRESH_COOKIE_PATH = '/auth/refresh';

const ACCESS_TTL_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Prazos de cada tipo de login. `idleMs` é a expiração deslizante (renovada a
 * cada refresh, ou seja, a inatividade tolerada); `absoluteMs`, o máximo de um
 * login por mais que ele seja renovado.
 *
 * - `persistent`: "Manter conectado", para o aparelho da própria pessoa.
 * - `browser`: o padrão. Pensado para computador compartilhado: o cookie
 *   some ao fechar o navegador, e quem o deixar aberto sai em 2 h sem uso.
 */
export const SESSION_LIFETIMES = {
  persistent: { idleMs: 7 * DAY_MS, absoluteMs: 30 * DAY_MS },
  browser: { idleMs: 2 * HOUR_MS, absoluteMs: 12 * HOUR_MS },
} as const;

function lifetimeOf(persistent: boolean) {
  return persistent ? SESSION_LIFETIMES.persistent : SESSION_LIFETIMES.browser;
}
/**
 * Janela em que o token anterior ainda é aceito sem ser tratado como roubo:
 * duas abas renovando ao mesmo tempo enviam o mesmo token.
 */
const ROTATION_GRACE_MS = 60 * 1000;

const USER_AGENT_MAX = 255;

/**
 * Quanto tempo uma sessão encerrada (revogada ou vencida) fica guardada antes
 * de ser apagada. A folga mantém o rastro de uma revogação por reuso para
 * investigar; depois disso, IP e navegador não têm mais para que ficar.
 */
export const ENDED_SESSION_RETENTION_DAYS = 30;

/** Tamanho mínimo dos segredos de assinatura (HS256 pede 256 bits de chave). */
export const MIN_SECRET_LENGTH = 32;

/**
 * Confere os segredos da sessão na subida da API: curtos demais, eles podem ser
 * descobertos por força bruta offline a partir de um token qualquer; iguais, um
 * access token passaria por refresh token a menos da checagem de `typ`. Falha
 * alto (a API não sobe) em vez de rodar com segredo fraco.
 */
export function assertSessionSecrets(accessSecret: string, refreshSecret: string): void {
  const problems: string[] = [];
  if (accessSecret.length < MIN_SECRET_LENGTH) {
    problems.push(`JWT_SECRET precisa ter pelo menos ${MIN_SECRET_LENGTH} caracteres`);
  }
  if (refreshSecret.length < MIN_SECRET_LENGTH) {
    problems.push(`JWT_REFRESH_SECRET precisa ter pelo menos ${MIN_SECRET_LENGTH} caracteres`);
  }
  if (accessSecret === refreshSecret) {
    problems.push('JWT_SECRET e JWT_REFRESH_SECRET precisam ser diferentes');
  }
  if (problems.length > 0) {
    throw new Error(`Segredos de sessão inválidos: ${problems.join('; ')}.`);
  }
}

interface AccessPayload {
  sub: string;
  sid: string;
  typ: 'access';
}

interface RefreshPayload {
  sub: string;
  sid: string;
  typ: 'refresh';
  rt: string;
}

export interface IssuedTokens {
  accessToken: string;
  /** `null` quando a renovação caiu na janela de tolerância (ver `refresh`). */
  refreshToken: string | null;
  /** "Manter conectado": decide se os cookies sobrevivem ao fechar o navegador. */
  persistent: boolean;
}

export interface CreateSessionOptions {
  /** "Manter conectado". Sem ele, vale o prazo curto (`SESSION_LIFETIMES.browser`). */
  persistent?: boolean;
}

export interface SessionMeta {
  userAgent?: string;
  ip?: string;
}

/** Usuário autenticado como os controllers recebem em `req.user`. */
export type AuthenticatedUser = User & { sessionId: string };

/**
 * Sessões de login revogáveis (plano de segurança, S1.3).
 *
 * Cada login cria uma `UserSession`. O access token (15 min) carrega o id da
 * sessão e é validado contra ela em toda requisição, na mesma consulta que já
 * carregava o usuário: revogar uma sessão derruba seu acesso imediatamente.
 *
 * O refresh token é de uso único: cada renovação troca o segredo guardado na
 * sessão. Apresentar um segredo antigo fora da janela de tolerância é
 * reutilização — sinal de token roubado — e revoga a sessão inteira.
 */
@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);
  private readonly isProduction = process.env.NODE_ENV === 'production';

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly securityEvents: SecurityEventsService,
  ) {
    // Na construção, que acontece na subida da API: segredo fraco nem chega a
    // assinar o primeiro token.
    assertSessionSecrets(
      this.config.getOrThrow<string>('JWT_SECRET'),
      this.config.getOrThrow<string>('JWT_REFRESH_SECRET'),
    );
  }

  // ── Emissão ──────────────────────────────────────────────────────────────

  async createSession(
    userId: string,
    meta: SessionMeta = {},
    { persistent = false }: CreateSessionOptions = {},
  ): Promise<IssuedTokens> {
    const now = Date.now();
    const lifetime = lifetimeOf(persistent);
    const secret = randomToken();
    const session = await this.prisma.userSession.create({
      data: {
        userId,
        refreshTokenHash: sha256Hex(secret),
        userAgent: meta.userAgent?.slice(0, USER_AGENT_MAX),
        ip: meta.ip,
        persistent,
        expiresAt: new Date(now + lifetime.idleMs),
        absoluteExpiresAt: new Date(now + lifetime.absoluteMs),
      },
    });
    return {
      accessToken: await this.signAccess(userId, session.id),
      refreshToken: await this.signRefresh(userId, session.id, secret, persistent),
      persistent,
    };
  }

  /**
   * Gira o refresh token. Lança `UnauthorizedException` para token inválido,
   * sessão encerrada ou reutilização detectada.
   */
  async refresh(refreshToken: string | undefined, meta: SessionMeta = {}): Promise<IssuedTokens> {
    const payload = await this.verifyRefresh(refreshToken);
    const session = await this.prisma.userSession.findUnique({ where: { id: payload.sid } });
    const now = new Date();

    if (!session || session.userId !== payload.sub || !this.isAlive(session, now)) {
      throw new UnauthorizedException('Sessão encerrada');
    }

    const presentedHash = sha256Hex(payload.rt);
    const { persistent } = session;
    const accessOnly = async (): Promise<IssuedTokens> => ({
      accessToken: await this.signAccess(session.userId, session.id),
      refreshToken: null,
      persistent,
    });

    if (safeEqual(presentedHash, session.refreshTokenHash)) {
      const secret = randomToken();
      // Condicional ao hash atual: duas renovações simultâneas com o mesmo
      // token não giram duas vezes — a segunda cai no ramo de tolerância.
      const { count } = await this.prisma.userSession.updateMany({
        where: { id: session.id, refreshTokenHash: session.refreshTokenHash, revokedAt: null },
        data: {
          refreshTokenHash: sha256Hex(secret),
          previousTokenHash: session.refreshTokenHash,
          rotatedAt: now,
          lastUsedAt: now,
          expiresAt: new Date(
            Math.min(
              now.getTime() + lifetimeOf(persistent).idleMs,
              session.absoluteExpiresAt.getTime(),
            ),
          ),
        },
      });
      if (count === 1) {
        return {
          accessToken: await this.signAccess(session.userId, session.id),
          refreshToken: await this.signRefresh(session.userId, session.id, secret, persistent),
          persistent,
        };
      }
      // Perdeu a corrida para outra renovação: é o mesmo caso da tolerância.
      return accessOnly();
    }

    const withinGrace =
      session.previousTokenHash !== null &&
      session.rotatedAt !== null &&
      safeEqual(presentedHash, session.previousTokenHash) &&
      now.getTime() - session.rotatedAt.getTime() <= ROTATION_GRACE_MS;

    if (withinGrace) {
      // Outra aba acabou de girar o token. Emite só o access token e não mexe
      // no cookie de refresh, que já recebeu (ou vai receber) o token novo.
      return accessOnly();
    }

    await this.revokeSession(session.id);
    this.logger.warn(`Reutilização de refresh token detectada; sessão ${session.id} revogada`);
    // Na trilha da conta: é o sinal mais forte de token roubado que a API tem.
    // IP e navegador são de quem apresentou o token antigo (o dono ou o ladrão).
    await this.securityEvents.record(session.userId, 'session_reuse_detected', {
      ip: meta.ip,
      userAgent: meta.userAgent,
      metadata: { sessionId: session.id },
    });
    throw new UnauthorizedException('Sessão encerrada');
  }

  // ── Validação do access token ────────────────────────────────────────────

  /** Usado pela `JwtStrategy`: uma consulta traz sessão e usuário juntos. */
  async validateAccess(payload: Partial<AccessPayload>): Promise<AuthenticatedUser> {
    if (payload.typ !== 'access' || !payload.sid || !payload.sub) {
      throw new UnauthorizedException();
    }
    const session = await this.prisma.userSession.findUnique({
      where: { id: payload.sid },
      include: { user: true },
    });
    if (!session || session.userId !== payload.sub || !this.isAlive(session, new Date())) {
      throw new UnauthorizedException();
    }
    return { ...session.user, sessionId: session.id };
  }

  // ── Revogação ────────────────────────────────────────────────────────────

  async revokeSession(sessionId: string): Promise<void> {
    await this.prisma.userSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /**
   * Encerra todas as sessões do usuário, exceto `exceptSessionId` quando informado.
   *
   * `db` permite revogar dentro da transação de quem chama (troca de senha):
   * assim a senha nova e o fim das sessões antigas acontecem juntos ou não
   * acontecem.
   */
  async revokeAllForUser(
    userId: string,
    exceptSessionId?: string,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<number> {
    const { count } = await db.userSession.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
      },
      data: { revokedAt: new Date() },
    });
    return count;
  }

  /** Sessões ativas da conta, da usada mais recentemente para a mais antiga. */
  listActive(userId: string, now = new Date()) {
    return this.prisma.userSession.findMany({
      where: {
        userId,
        revokedAt: null,
        expiresAt: { gt: now },
        absoluteExpiresAt: { gt: now },
      },
      select: { id: true, userAgent: true, createdAt: true, lastUsedAt: true, persistent: true },
      orderBy: { lastUsedAt: 'desc' },
    });
  }

  /**
   * Encerra uma sessão **da própria conta**. `false` quando ela não existe, é
   * de outra conta ou já tinha acabado: quem chama responde 404 nos três casos,
   * sem revelar qual.
   */
  async revokeOwnSession(userId: string, sessionId: string): Promise<boolean> {
    const now = new Date();
    const { count } = await this.prisma.userSession.updateMany({
      where: {
        id: sessionId,
        userId,
        revokedAt: null,
        expiresAt: { gt: now },
        absoluteExpiresAt: { gt: now },
      },
      data: { revokedAt: now },
    });
    return count === 1;
  }

  /**
   * Descobre a sessão pelos cookies, para o logout. Aceita access token
   * expirado: sair não pode depender de a sessão ainda estar ativa.
   */
  async sessionIdFromRequest(req: Request): Promise<string | null> {
    const access = req.cookies?.[ACCESS_COOKIE] as string | undefined;
    if (access) {
      try {
        const payload = await this.jwt.verifyAsync<AccessPayload>(access, {
          secret: this.config.getOrThrow<string>('JWT_SECRET'),
          ignoreExpiration: true,
        });
        if (payload.sid) return payload.sid;
      } catch {
        // Assinatura inválida: ignora e tenta o refresh.
      }
    }
    const refresh = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (refresh) {
      try {
        const payload = await this.jwt.verifyAsync<RefreshPayload>(refresh, {
          secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET'),
          ignoreExpiration: true,
        });
        if (payload.sid) return payload.sid;
      } catch {
        return null;
      }
    }
    return null;
  }

  // ── Retenção ─────────────────────────────────────────────────────────────

  /**
   * Apaga as sessões encerradas há mais de {@link ENDED_SESSION_RETENTION_DAYS}
   * dias (docs/011-retencao-e-backups.md). Uma sessão termina quando é
   * revogada ou quando vence; `expiresAt` nunca passa do prazo absoluto, então
   * basta olhar as duas datas. Sessões ativas nunca entram.
   */
  async purgeEnded(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - ENDED_SESSION_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const { count } = await this.prisma.userSession.deleteMany({
      where: { OR: [{ revokedAt: { lt: cutoff } }, { expiresAt: { lt: cutoff } }] },
    });
    return count;
  }

  // ── Cookies ──────────────────────────────────────────────────────────────

  /**
   * `SameSite=Lax`: o site (`zeloo.app.br`) e a API (`api.zeloo.app.br`) são o
   * mesmo *site*, então os cookies vão em toda chamada do app e deixam de ir em
   * requisições disparadas por páginas de terceiros. Era `None` em produção
   * enquanto o app também rodava em `*.vercel.app`, outro site.
   */
  get cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.isProduction,
    };
  }

  /**
   * Grava os cookies da sessão. Sem "Manter conectado", nenhum leva `maxAge`:
   * são cookies de sessão do navegador, que somem ao fechá-lo. O prazo de
   * verdade continua no JWT e na `UserSession`.
   */
  setAuthCookies(res: Response, tokens: IssuedTokens): void {
    const base = this.cookieOptions;
    const lifetime = (maxAge: number) => (tokens.persistent ? { maxAge } : {});
    res.cookie(ACCESS_COOKIE, tokens.accessToken, { ...base, ...lifetime(ACCESS_TTL_MS) });
    if (tokens.refreshToken) {
      res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
        ...base,
        path: REFRESH_COOKIE_PATH,
        ...lifetime(SESSION_LIFETIMES.persistent.idleMs),
      });
      // Versões anteriores gravavam o refresh no path `/`; sem limpar, o cookie
      // antigo continuaria indo em toda requisição até expirar.
      res.clearCookie(REFRESH_COOKIE, base);
    }
    issueCsrfCookie(res, base);
  }

  clearAuthCookies(res: Response): void {
    const base = this.cookieOptions;
    res.clearCookie(ACCESS_COOKIE, base);
    res.clearCookie(REFRESH_COOKIE, { ...base, path: REFRESH_COOKIE_PATH });
    res.clearCookie(REFRESH_COOKIE, base);
    clearCsrfCookie(res, base);
  }

  // ── Internos ─────────────────────────────────────────────────────────────

  private isAlive(
    session: { revokedAt: Date | null; expiresAt: Date; absoluteExpiresAt: Date },
    now: Date,
  ): boolean {
    return (
      session.revokedAt === null &&
      session.expiresAt.getTime() > now.getTime() &&
      session.absoluteExpiresAt.getTime() > now.getTime()
    );
  }

  private signAccess(userId: string, sessionId: string): Promise<string> {
    const payload: AccessPayload = { sub: userId, sid: sessionId, typ: 'access' };
    return this.jwt.signAsync(payload, {
      secret: this.config.getOrThrow<string>('JWT_SECRET'),
      expiresIn: ACCESS_TTL_MS / 1000,
    });
  }

  private signRefresh(
    userId: string,
    sessionId: string,
    secret: string,
    persistent: boolean,
  ): Promise<string> {
    const payload: RefreshPayload = { sub: userId, sid: sessionId, typ: 'refresh', rt: secret };
    return this.jwt.signAsync(payload, {
      secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET'),
      expiresIn: lifetimeOf(persistent).idleMs / 1000,
    });
  }

  private async verifyRefresh(token: string | undefined): Promise<RefreshPayload> {
    if (!token) throw new UnauthorizedException('Sessão encerrada');
    try {
      const payload = await this.jwt.verifyAsync<RefreshPayload>(token, {
        secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET'),
      });
      if (payload.typ !== 'refresh' || !payload.sid || !payload.rt) throw new Error('formato');
      return payload;
    } catch {
      throw new UnauthorizedException('Sessão encerrada');
    }
  }
}
