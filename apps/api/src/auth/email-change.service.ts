import { randomBytes } from 'node:crypto';

import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

import { fieldInvalid } from '../common/field-errors';
import { webUrl } from '../common/web-url.util';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  RequestContext,
  SecurityEventsService,
  maskEmail,
} from '../security-events/security-events.service';
import { LoginAttemptsService } from './login-attempts.service';
import { PasswordChangeNotifier } from './password-change-notifier.service';
import { hashResetToken } from './password-reset.service';
import { SessionService } from './session.service';

/** Validade do link "Não fui eu". Mais longo que o da senha: o aviso pode demorar a ser lido. */
export const REVERT_TOKEN_TTL_DAYS = 7;
export const INVALID_REVERT_LINK_MESSAGE =
  'Este link é inválido, já foi usado ou passou do prazo de 7 dias.';

export interface EmailChangedNotice {
  previousEmail: string;
  newEmail: string;
  name: string;
  /** Token em claro do link "Não fui eu", vindo de `issueRevertToken`. */
  token: string;
  changedAt?: Date;
}

/**
 * Troca de e-mail: aviso ao endereço antigo e o link "Não fui eu".
 *
 * Depois da troca, o "Esqueci minha senha" manda o link para o endereço novo.
 * Se quem trocou foi um invasor, o dono só recupera a conta pelo link enviado
 * ao endereço antigo: ele devolve o e-mail, troca a senha (que o invasor
 * conhece) e encerra todas as sessões.
 */
@Injectable()
export class EmailChangeService {
  private readonly logger = new Logger(EmailChangeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly securityEvents: SecurityEventsService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
    private readonly notifier: PasswordChangeNotifier,
    private readonly loginAttempts: LoginAttemptsService,
  ) {}

  /**
   * Cria o link "Não fui eu", na mesma transação da troca: se a troca for
   * desfeita, o link também some. Retorna o token em claro, que só vai no e-mail.
   *
   * Links anteriores da conta continuam valendo. Um invasor que trocasse o
   * e-mail duas vezes não pode, com isso, invalidar o link do dono.
   */
  async issueRevertToken(
    tx: Prisma.TransactionClient,
    userId: string,
    previousEmail: string,
    now = new Date(),
  ): Promise<string> {
    const token = randomBytes(32).toString('hex');
    await tx.emailChangeRevertToken.create({
      data: {
        userId,
        tokenHash: hashResetToken(token),
        previousEmail,
        expiresAt: new Date(now.getTime() + REVERT_TOKEN_TTL_DAYS * 24 * 60 * 60_000),
      },
    });
    return token;
  }

  /**
   * O endereço está reservado por um link "Não fui eu" ainda válido de outra
   * conta? Sem a reserva, o invasor cadastraria o endereço antigo numa conta
   * nova, e o link do dono não teria para onde devolver a conta.
   */
  async isReserved(email: string, exceptUserId?: string): Promise<boolean> {
    const found = await this.prisma.emailChangeRevertToken.findFirst({
      where: {
        previousEmail: { equals: email, mode: 'insensitive' },
        expiresAt: { gt: new Date() },
        ...(exceptUserId ? { userId: { not: exceptUserId } } : {}),
      },
      select: { id: true },
    });
    return found !== null;
  }

  /**
   * Avisa o endereço antigo, sem esperar. O e-mail já mudou: falha de envio
   * não vira erro para quem trocou. Ela fica no log e na métrica.
   */
  notify(notice: EmailChangedNotice): void {
    void this.send(notice).catch((error: unknown) => {
      this.logger.error(
        'Falha ao enviar o aviso de e-mail trocado',
        error instanceof Error ? error.stack : undefined,
      );
    });
  }

  /** Monta e envia o aviso. Separado de `notify` para os testes. */
  async send(notice: EmailChangedNotice): Promise<void> {
    await this.mail.sendEmailChanged({
      to: notice.previousEmail,
      name: notice.name,
      newEmailMasked: maskEmail(notice.newEmail),
      changedAt: notice.changedAt ?? new Date(),
      // No fragmento, como o link de redefinição: o token não chega a servidor nenhum.
      revertUrl: `${webUrl(this.config)}/recuperar-conta#token=${notice.token}`,
      revertValidDays: REVERT_TOKEN_TTL_DAYS,
    });
  }

  /**
   * "Não fui eu": devolve a conta ao e-mail antigo com a senha nova e encerra
   * todas as sessões, inclusive as de quem fez a troca.
   */
  async revert(
    token: string,
    newPassword: string,
    context: RequestContext = {},
  ): Promise<{ message: string }> {
    const record = await this.prisma.emailChangeRevertToken.findUnique({
      where: { tokenHash: hashResetToken(token) },
      select: { id: true, userId: true, previousEmail: true, expiresAt: true },
    });
    if (!record || record.expiresAt <= new Date()) throw this.invalidLink();

    const passwordHash = await bcrypt.hash(newPassword, 12);
    // Tudo numa transação: se algo falhar, nada muda e o link continua servindo.
    const done = await this.prisma.$transaction(async (tx) => {
      // Consome o link de forma atômica: dois envios simultâneos não passam os dois.
      const { count } = await tx.emailChangeRevertToken.deleteMany({
        where: { id: record.id, expiresAt: { gt: new Date() } },
      });
      if (count === 0) return null;

      // A reserva impede que o endereço antigo vá para outra conta; se mesmo
      // assim ele estiver em uso, não se sobrescreve nada.
      const owner = await tx.user.findFirst({
        where: {
          email: { equals: record.previousEmail, mode: 'insensitive' },
          id: { not: record.userId },
        },
        select: { id: true },
      });
      if (owner) {
        throw new ConflictException('O e-mail antigo já está sendo usado em outra conta.');
      }

      const before = await tx.user.findUniqueOrThrow({
        where: { id: record.userId },
        select: { email: true },
      });
      const user = await tx.user.update({
        where: { id: record.userId },
        data: { email: record.previousEmail, passwordHash },
        select: { id: true, email: true, name: true },
      });
      // Os outros links da conta saem junto, inclusive os que foram para o
      // endereço de quem fez a troca; links de redefinição também.
      await tx.emailChangeRevertToken.deleteMany({ where: { userId: record.userId } });
      await tx.passwordResetToken.deleteMany({ where: { userId: record.userId } });
      const encerradas = await this.sessions.revokeAllForUser(record.userId, undefined, tx);
      return { user, before: before.email, encerradas };
    });
    if (done === null) throw this.invalidLink();

    await this.securityEvents.record(record.userId, 'email_change_reverted', {
      ...context,
      metadata: {
        de: maskEmail(done.before),
        para: maskEmail(done.user.email),
        sessoesEncerradas: done.encerradas,
      },
    });
    // Vai para o endereço devolvido e lembra do WhatsApp vinculado, que o
    // invasor pode ter trocado.
    this.notifier.notify(done.user, 'revert');
    // Com a senha nova, o dono entra na hora, mesmo que alguém tenha esgotado
    // as tentativas do e-mail devolvido.
    await this.loginAttempts.clear(done.user.email);

    return { message: 'A conta voltou para o seu e-mail. Entre com a senha nova.' };
  }

  /** Apaga os links vencidos. Retorna quantos foram removidos. */
  async purgeExpired(now = new Date()): Promise<number> {
    const { count } = await this.prisma.emailChangeRevertToken.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    return count;
  }

  private invalidLink() {
    return fieldInvalid('token', INVALID_REVERT_LINK_MESSAGE);
  }
}
