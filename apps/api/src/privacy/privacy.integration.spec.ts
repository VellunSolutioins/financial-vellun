import { randomUUID } from 'crypto';

import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';

import {
  FinancialEnv,
  createFinancialEnv,
  dayFromToday,
  integration,
} from '../../test/financial-test-env';
import { AuthService } from '../auth/auth.service';
import { SessionService } from '../auth/session.service';
import { SubscriptionAuditService } from '../billing/services/subscription-audit.service';
import { AccountDeletionService } from './account-deletion.service';
import { AccountExportService } from './account-export.service';
import { PrivacyController } from './privacy.controller';

/** Telefone e e-mail aleatórios: a linha de WhatsApp e a de cadastro sobrevivem entre rodadas. */
function randomPhone(): string {
  const n = (digits: number) =>
    String(Math.floor(Math.random() * 10 ** digits)).padStart(digits, '0');
  return `(41) 9${n(4)}-${n(4)}`;
}

/**
 * O caminho de verdade: senha, sessão, cookies, exclusão e o que dá para fazer depois
 * (entrar, renovar, cadastrar de novo). O Asaas é o único dublê.
 */
integration('privacidade: exclusão e exportação pela API (PostgreSQL)', () => {
  let env: FinancialEnv;
  let prisma: FinancialEnv['prisma'];
  let sessions: SessionService;
  let auth: AuthService;
  let controller: PrivacyController;
  let exporter: AccountExportService;
  let planId: string;

  const cancelSubscription = jest.fn();
  const deleteCustomer = jest.fn();
  const provider = { name: 'teste-privacidade-api', cancelSubscription, deleteCustomer };
  const PASSWORD = `Senha-${randomUUID()}`;
  const phones: string[] = [];

  beforeAll(async () => {
    env = await createFinancialEnv();
    prisma = env.prisma;
    const config = {
      getOrThrow: (key: string) =>
        ({ JWT_SECRET: 'x'.repeat(32), JWT_REFRESH_SECRET: 'y'.repeat(32) })[key],
      get: () => undefined,
    };
    sessions = new SessionService(
      prisma as any,
      new JwtService({}),
      config as any,
      { record: jest.fn() } as any,
    );
    auth = new AuthService(
      prisma as any,
      sessions,
      { hasLinkedPhone: async () => false } as any,
      { consume: async () => ({ attempt: 1, retryAfterMs: 0 }), clear: async () => {} } as any,
      { record: jest.fn() } as any,
      { isReserved: async () => false } as any,
    );
    const deletion = new AccountDeletionService(
      prisma,
      new SubscriptionAuditService(prisma),
      { sendAccountDeleted: jest.fn().mockResolvedValue(undefined) } as any,
      provider as any,
    );
    exporter = new AccountExportService(prisma);
    controller = new PrivacyController(deletion, exporter, sessions);
    planId = (
      await prisma.plan.create({
        data: {
          code: `teste-${randomUUID()}`,
          name: 'Plano de teste',
          price: '49.90',
          interval: 'monthly',
          isActive: false,
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (!env) return;
    await prisma.payment.deleteMany({ where: { provider: provider.name } });
    await prisma.subscription.deleteMany({ where: { planId } });
    await prisma.plan.deleteMany({ where: { id: planId } });
    await prisma.whatsappContact.deleteMany({
      where: { phoneNumber: { in: phones }, userId: null },
    });
    await env.close();
  });

  beforeEach(() => {
    cancelSubscription.mockReset().mockResolvedValue(undefined);
    deleteCustomer.mockReset().mockResolvedValue(undefined);
  });

  /** Cadastra pelo `AuthService` de verdade e abre uma sessão. */
  async function signUp() {
    const phone = randomPhone();
    const email = `priv-${randomUUID()}@example.test`;
    await auth.register({
      name: 'Fulana de Tal',
      email,
      phone,
      password: PASSWORD,
      profileType: 'individual',
    } as any);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const tokens = await sessions.createSession(user.id);
    const sessionUser = await sessions.validateAccess(
      new JwtService({}).decode(tokens.accessToken) as any,
    );
    return { user, tokens, sessionUser, email, phone };
  }

  const response = () => ({ clearCookie: jest.fn(), cookie: jest.fn(), setHeader: jest.fn() });
  const request = (user: unknown) => ({ user }) as any;

  it('senha errada: nada é tocado, nem no Asaas', async () => {
    const mine = await signUp();
    await prisma.subscription.create({
      data: {
        userId: mine.user.id,
        planId,
        status: 'active',
        provider: provider.name,
        providerSubscriptionId: `sub_${randomUUID()}`,
      },
    });

    await expect(
      controller.deleteAccount(request(mine.sessionUser), response() as any, {
        password: 'errada',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(cancelSubscription).not.toHaveBeenCalled();
    expect(await prisma.user.findUnique({ where: { id: mine.user.id } })).not.toBeNull();
    expect(await prisma.userSession.count({ where: { userId: mine.user.id } })).toBe(1);
  });

  it('com a senha certa: exclui, limpa os cookies e fecha todas as portas', async () => {
    const mine = await signUp();
    phones.push(mine.phone);
    const res = response();

    const result = await controller.deleteAccount(request(mine.sessionUser), res as any, {
      password: PASSWORD,
    });

    expect(result).toEqual({ message: 'Conta excluída.' });
    expect(res.clearCookie).toHaveBeenCalled();
    expect(await prisma.user.findUnique({ where: { id: mine.user.id } })).toBeNull();

    // O token de acesso que ainda está no navegador não vale mais.
    await expect(
      sessions.validateAccess(new JwtService({}).decode(mine.tokens.accessToken) as any),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    // Renovar também falha.
    await expect(sessions.refresh(mine.tokens.refreshToken!)).rejects.toBeDefined();
    // E entrar de novo.
    await expect(auth.login({ email: mine.email, password: PASSWORD } as any)).rejects.toThrow(
      'Credenciais inválidas',
    );

    // O mesmo e-mail e o mesmo telefone voltam a poder se cadastrar.
    const again = await auth.register({
      name: 'Fulana de Novo',
      email: mine.email,
      phone: mine.phone,
      password: PASSWORD,
      profileType: 'individual',
    } as any);
    expect(again.email).toBe(mine.email);
    expect(again.id).not.toBe(mine.user.id);
  });

  it('o mesmo número de WhatsApp pode ser vinculado de novo por outra conta', async () => {
    const mine = await signUp();
    const e164 = `+5541${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`.slice(0, 14);
    phones.push(e164);
    await prisma.whatsappContact.create({
      data: { userId: mine.user.id, phoneNumber: e164, isVerified: true, verifiedAt: new Date() },
    });

    await controller.deleteAccount(request(mine.sessionUser), response() as any, {
      password: PASSWORD,
    });

    const other = await env.createUser();
    const linked = await prisma.whatsappContact.create({
      data: { userId: other, phoneNumber: e164, isVerified: true, verifiedAt: new Date() },
    });
    expect(linked.phoneNumber).toBe(e164);
  });

  describe('exportação', () => {
    async function withData(label: string) {
      const userId = await env.createUser();
      await prisma.user.update({ where: { id: userId }, data: { name: `Titular ${label}` } });
      const account = await env.account(userId, 1000);
      await env.transactions.create(userId, {
        accountId: account,
        type: 'expense',
        amount: 42,
        description: `Compra ${label}`,
        transactionDate: dayFromToday(0),
      });
      const subscription = await prisma.subscription.create({
        data: {
          userId,
          planId,
          status: 'active',
          provider: provider.name,
          providerSubscriptionId: `sub_${randomUUID()}`,
          providerCustomerId: `cus_${randomUUID()}`,
        },
      });
      await prisma.payment.create({
        data: {
          userId,
          subscriptionId: subscription.id,
          provider: provider.name,
          providerPaymentId: `pay_${randomUUID()}`,
          amount: '49.90',
          status: 'paid',
          paidAt: new Date(),
          dueAt: new Date(),
        },
      });
      await prisma.paymentWebhookEvent.create({
        data: {
          provider: provider.name,
          providerEventId: `evt_${randomUUID()}`,
          eventType: 'PAYMENT_CONFIRMED',
          status: 'processed',
          subscriptionId: subscription.id,
          sanitizedPayload: { segredo: 'payload-tecnico' },
        },
      });
      return userId;
    }

    it('leva os dados do titular e só os dele', async () => {
      const a = await withData('A');
      const b = await withData('B');

      const result = await exporter.export(a);
      const text = JSON.stringify(result);

      expect(result.schemaVersion).toBe(1);
      expect(result.user).toMatchObject({ id: a, name: 'Titular A' });
      expect(text).toContain('Compra A');
      expect(text).not.toContain('Compra B');
      expect(text).not.toContain(b);
      expect(result.data.transactions).toHaveLength(1);
      expect(result.data.accounts.length).toBeGreaterThanOrEqual(1);
      expect(result.data.subscriptions).toHaveLength(1);
      expect(result.data.payments).toHaveLength(1);
    });

    it('não leva hash de senha, token nem payload técnico do PSP', async () => {
      const a = await withData('C');
      await prisma.user.update({ where: { id: a }, data: { passwordHash: 'hash-secreto-123' } });
      await prisma.userSession.create({
        data: {
          userId: a,
          refreshTokenHash: 'token-secreto-456',
          expiresAt: new Date(Date.now() + 3600_000),
          absoluteExpiresAt: new Date(Date.now() + 7200_000),
        },
      });

      const text = JSON.stringify(await exporter.export(a));

      expect(text).not.toContain('hash-secreto-123');
      expect(text).not.toContain('token-secreto-456');
      expect(text).not.toContain('payload-tecnico');
      expect(text).not.toMatch(/passwordHash|refreshTokenHash|sanitizedPayload/);
    });

    it('o endpoint entrega o arquivo para baixar, sem cache', async () => {
      const a = await withData('D');
      const res = response();

      const result = await controller.export(request({ id: a }), res as any);

      expect(result.user).toMatchObject({ id: a });
      expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
      expect(res.setHeader).toHaveBeenCalledWith(
        'Content-Disposition',
        expect.stringMatching(/^attachment; filename="zeloo-meus-dados-\d{4}-\d{2}-\d{2}\.json"$/),
      );
    });
  });
});
