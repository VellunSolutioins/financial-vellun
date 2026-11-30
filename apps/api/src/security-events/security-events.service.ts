import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';

/** Eventos registrados na trilha da conta. */
export type SecurityEventType =
  | 'password_changed'
  | 'password_reset_requested'
  | 'password_reset'
  | 'email_changed'
  /** Link "Não fui eu" usado: o e-mail voltou ao anterior, com senha nova. */
  | 'email_change_reverted'
  | 'phone_verified'
  | 'phone_unlinked'
  | 'sessions_revoked'
  /** Uma sessão encerrada pela lista de aparelhos em "Minha Conta". */
  | 'session_revoked'
  /** Login com senha (uma sessão nova). */
  | 'login'
  /** Senha errada para uma conta que existe (no máximo 5 por janela; ver LoginAttemptsService). */
  | 'login_failed'
  /** Refresh token antigo apresentado fora da janela de tolerância: a sessão foi revogada. */
  | 'session_reuse_detected';

/** Origem da requisição que provocou a mudança. */
export interface RequestContext {
  ip?: string;
  userAgent?: string;
}

export interface SecurityEventContext extends RequestContext {
  metadata?: Prisma.InputJsonValue;
}

const USER_AGENT_MAX = 255;

/**
 * Trilha append-only das mudanças de identidade da conta (plano de segurança, S4).
 *
 * Serve para o usuário e o suporte reconstruírem o que aconteceu — trocaram a
 * senha? o e-mail? de onde? — e é gravada mesmo quando a ação partiu de uma
 * sessão legítima, porque é justamente a sessão roubada que parece legítima.
 *
 * **Best-effort**: falhar em registrar não pode desfazer a troca de senha que o
 * usuário acabou de pedir. A falha vai para o log da aplicação.
 *
 * A exceção é quem passa `db` (o cliente de uma transação): ali o evento faz
 * parte da regra — o limite de pedidos de redefinição conta esses eventos — e a
 * falha propaga. Engoli-la nem adiantaria: o Postgres já teria abortado a
 * transação, e o commit falharia do mesmo jeito.
 */
@Injectable()
export class SecurityEventsService {
  private readonly logger = new Logger(SecurityEventsService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Apaga os eventos de acesso com mais de {@link ACCESS_EVENT_RETENTION_DAYS}
   * dias. O trigger da tabela recusa UPDATE e TRUNCATE, não DELETE: é o que
   * permite esta retenção e a exclusão de conta.
   */
  async purgeAccessEvents(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - ACCESS_EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const { count } = await this.prisma.userSecurityEvent.deleteMany({
      where: { type: { in: ACCESS_EVENT_TYPES }, createdAt: { lt: cutoff } },
    });
    return count;
  }

  async record(
    userId: string,
    type: SecurityEventType,
    context: SecurityEventContext = {},
    db?: Prisma.TransactionClient,
  ): Promise<void> {
    const data = {
      userId,
      type,
      ip: context.ip,
      userAgent: context.userAgent?.slice(0, USER_AGENT_MAX),
      metadata: context.metadata,
    };
    if (db) {
      await db.userSecurityEvent.create({ data });
      return;
    }
    try {
      await this.prisma.userSecurityEvent.create({ data });
    } catch (error) {
      this.logger.error(
        `Falha ao registrar evento de segurança (${type}) do usuário ${userId}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}

/**
 * Eventos de **acesso**, um por login: guardam IP e navegador, como as sessões,
 * e saem no mesmo prazo delas (docs/011-retencao-e-backups.md). Os demais
 * (mudanças de senha, e-mail, telefone, reuso de token) ficam enquanto a conta
 * existir.
 */
export const ACCESS_EVENT_TYPES: SecurityEventType[] = ['login', 'login_failed'];
export const ACCESS_EVENT_RETENTION_DAYS = 30;

/** `joao.silva@example.com` → `j***@example.com`. A trilha não guarda o e-mail inteiro. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  return `${local.slice(0, 1)}***@${domain}`;
}
