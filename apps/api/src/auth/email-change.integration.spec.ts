import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';

import { FinancialEnv, createFinancialEnv, integration } from '../../test/financial-test-env';
import { SecurityEventsService } from '../security-events/security-events.service';
import { UsersService } from '../users/users.service';
import { EmailChangeService } from './email-change.service';
import { SessionService } from './session.service';

const TEST_PASSWORD = 'p'.repeat(12);
const NEW_PASSWORD = 'n'.repeat(12);

/**
 * "Não fui eu" de ponta a ponta no PostgreSQL: a troca de e-mail cria o link,
 * o link devolve a conta ao endereço antigo com senha nova, derruba as
 * sessões e invalida os links de quem fez a troca.
 */
integration('troca de e-mail e "Não fui eu" (PostgreSQL)', () => {
  let env: FinancialEnv;
  let sessions: SessionService;
  let emailChange: EmailChangeService;
  let users: UsersService;
  const mail = { sendEmailChanged: jest.fn().mockResolvedValue(undefined) };
  const notifier = { notify: jest.fn() };
  const loginAttempts = { clear: jest.fn().mockResolvedValue(undefined) };

  beforeAll(async () => {
    env = await createFinancialEnv();
    const config = {
      get: () => 'https://app.example.com',
      getOrThrow: (key: string) =>
        ({ JWT_SECRET: 'x'.repeat(32), JWT_REFRESH_SECRET: 'y'.repeat(32) })[key],
    };
    const securityEvents = new SecurityEventsService(env.prisma as any);
    sessions = new SessionService(
      env.prisma as any,
      new JwtService({}),
      config as any,
      securityEvents,
    );
    emailChange = new EmailChangeService(
      env.prisma as any,
      sessions,
      securityEvents,
      mail as any,
      config as any,
      notifier as any,
      loginAttempts as any,
    );
    users = new UsersService(
      env.prisma as any,
      sessions,
      securityEvents,
      notifier as any,
      emailChange,
    );
  });

  afterAll(async () => {
    if (env) await env.close();
  });

  /** Troca o e-mail e devolve o token do link enviado ao endereço antigo. */
  async function changeEmail(userId: string, email: string, password: string) {
    mail.sendEmailChanged.mockClear();
    await users.updateUser(userId, { email, currentPassword: password });
    await new Promise((resolve) => setImmediate(resolve));
    const [[sent]] = mail.sendEmailChanged.mock.calls;
    return { to: sent.to as string, token: String(sent.revertUrl).split('#token=')[1] };
  }

  it('devolve a conta ao dono, mesmo depois de duas trocas do invasor', async () => {
    const userId = await env.createUser();
    const original = (await env.prisma.user.findUniqueOrThrow({ where: { id: userId } })).email;
    await env.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await bcrypt.hash(TEST_PASSWORD, 4) },
    });
    await sessions.createSession(userId);
    await sessions.createSession(userId);

    // O invasor troca para um endereço seu, e depois para outro.
    const suffix = Math.random().toString(36).slice(2);
    const first = await changeEmail(userId, `invasor-${suffix}@example.test`, TEST_PASSWORD);
    expect(first.to).toBe(original);
    const second = await changeEmail(userId, `outro-${suffix}@example.test`, TEST_PASSWORD);
    expect(second.to).toBe(`invasor-${suffix}@example.test`);

    // Enquanto o link do dono vale, o endereço antigo fica reservado para outras contas.
    await expect(emailChange.isReserved(original.toUpperCase())).resolves.toBe(true);
    await expect(emailChange.isReserved(original, userId)).resolves.toBe(false);

    await expect(emailChange.revert(first.token, NEW_PASSWORD)).resolves.toMatchObject({
      message: expect.stringContaining('voltou'),
    });

    const user = await env.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.email).toBe(original);
    await expect(bcrypt.compare(NEW_PASSWORD, user.passwordHash)).resolves.toBe(true);
    const active = await env.prisma.userSession.count({ where: { userId, revokedAt: null } });
    expect(active).toBe(0);
    await expect(env.prisma.emailChangeRevertToken.count({ where: { userId } })).resolves.toBe(0);

    const event = await env.prisma.userSecurityEvent.findFirst({
      where: { userId, type: 'email_change_reverted' },
    });
    expect(event?.metadata).toMatchObject({ sessoesEncerradas: 2 });
    expect(notifier.notify).toHaveBeenCalledWith(
      { id: userId, email: original, name: user.name },
      'revert',
    );
    // Se alguém esgotou as tentativas do e-mail devolvido, o dono entra na hora.
    expect(loginAttempts.clear).toHaveBeenCalledWith(original);

    // Nem o link do dono serve de novo, nem o que foi para o endereço do invasor.
    await expect(emailChange.revert(first.token, NEW_PASSWORD)).rejects.toMatchObject({
      response: { errors: [{ field: 'token' }] },
    });
    await expect(emailChange.revert(second.token, TEST_PASSWORD)).rejects.toMatchObject({
      response: { errors: [{ field: 'token' }] },
    });
  });

  it('link vencido não serve e sai na limpeza', async () => {
    const userId = await env.createUser();
    await env.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await bcrypt.hash(TEST_PASSWORD, 4) },
    });
    const suffix = Math.random().toString(36).slice(2);
    const { token } = await changeEmail(userId, `novo-${suffix}@example.test`, TEST_PASSWORD);
    await env.prisma.emailChangeRevertToken.updateMany({
      where: { userId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    await expect(emailChange.revert(token, NEW_PASSWORD)).rejects.toMatchObject({
      response: { errors: [{ field: 'token' }] },
    });
    await expect(emailChange.purgeExpired()).resolves.toBeGreaterThanOrEqual(1);
    await expect(env.prisma.emailChangeRevertToken.count({ where: { userId } })).resolves.toBe(0);
  });
});
