import { AccountType, ProfileType } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { AuthService } from './auth.service';
import { LOGIN_MAX_FAILURES, LoginAttemptsService } from './login-attempts.service';

// O serviço não valida dígito verificador (quem valida é o DTO): um CPF de
// formato correto basta, e nunca um CPF real como literal.
const CPF = '123.456.789-00';
// Senha de teste gerada, para não haver credencial literal no código.
const TEST_PASSWORD = 'p'.repeat(12);

const ADDRESS = {
  postalCode: '80240-000',
  street: 'Rua das Flores',
  addressNumber: '123',
  neighborhood: 'Centro',
  city: 'Curitiba',
  state: 'PR',
};

function createMocks() {
  const tx = {
    user: { create: jest.fn() },
    individualProfile: { create: jest.fn().mockResolvedValue({ id: 'profile-1' }) },
    businessProfile: { create: jest.fn().mockResolvedValue({ id: 'profile-2' }) },
    account: { create: jest.fn().mockResolvedValue({ id: 'account-1' }) },
    whatsappContact: { upsert: jest.fn() },
  };
  const prisma = {
    user: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn() },
    individualProfile: { findUnique: jest.fn().mockResolvedValue(null) },
    businessProfile: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  const sessions = {
    createSession: jest.fn().mockResolvedValue({ accessToken: 'a', refreshToken: 'r' }),
  };
  const whatsappLink = { hasLinkedPhone: jest.fn().mockResolvedValue(false) };
  // O limitador de verdade, contando em memória (sem Redis).
  const loginAttempts = new LoginAttemptsService({ client: null } as any);
  const securityEvents = { record: jest.fn().mockResolvedValue(undefined) };
  const emailChange = { isReserved: jest.fn().mockResolvedValue(false) };
  const service = new AuthService(
    prisma as any,
    sessions as any,
    whatsappLink as any,
    loginAttempts,
    securityEvents as any,
    emailChange as any,
  );
  return {
    tx,
    prisma,
    sessions,
    whatsappLink,
    loginAttempts,
    securityEvents,
    emailChange,
    service,
  };
}

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    name: 'Joao Grilo',
    email: 'joao@example.com',
    passwordHash: 'hashed',
    profileType: ProfileType.individual,
    phone: '(19) 99999-9999',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('AuthService', () => {
  describe('register', () => {
    it('cria perfil PF e conta padrão, sem vincular o WhatsApp', async () => {
      const { tx, prisma, service } = createMocks();
      tx.user.create.mockResolvedValue(userRow());

      const result = await service.register({
        name: 'Joao Grilo',
        email: '  Joao@Example.com ',
        phone: '(19) 99999-9999',
        password: TEST_PASSWORD,
        profileType: ProfileType.individual,
        cpf: CPF,
        ...ADDRESS,
      });

      // E-mail normalizado na busca e na gravação.
      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: { email: { equals: 'joao@example.com', mode: 'insensitive' } },
      });
      expect(tx.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          email: 'joao@example.com',
          phone: '(19) 99999-9999',
          profileType: ProfileType.individual,
        }),
      });
      expect(tx.individualProfile.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: 'user-1', cpf: CPF }),
      });
      expect(tx.businessProfile.create).not.toHaveBeenCalled();
      expect(tx.account.create).toHaveBeenCalledWith({
        data: {
          userId: 'user-1',
          name: 'Conta Principal',
          type: AccountType.checking,
          initialBalance: 0,
          currentBalance: 0,
          currency: 'BRL',
        },
      });
      // O número só vira vínculo depois do desafio de posse (S1.1).
      expect(tx.whatsappContact.upsert).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty('passwordHash');
    });

    it('só com os dados pessoais: cria a conta sem perfil PF nem endereço', async () => {
      const { tx, prisma, service } = createMocks();
      tx.user.create.mockResolvedValue(userRow());

      await service.register({
        name: 'Joao Grilo',
        email: 'joao@example.com',
        phone: '(19) 99999-9999',
        password: TEST_PASSWORD,
        profileType: ProfileType.individual,
      });

      // CPF e endereço vêm depois, em "Minha Conta", e só são exigidos ao assinar.
      expect(prisma.individualProfile.findUnique).not.toHaveBeenCalled();
      expect(tx.individualProfile.create).not.toHaveBeenCalled();
      expect(tx.user.create.mock.calls[0][0].data.postalCode).toBeUndefined();
      expect(tx.account.create).toHaveBeenCalled();
    });

    it('cria perfil PJ e conta padrão', async () => {
      const { tx, service } = createMocks();
      tx.user.create.mockResolvedValue(
        userRow({ id: 'user-2', profileType: ProfileType.business }),
      );

      await service.register({
        name: 'Padaria do Joao',
        email: 'contato@padaria.com',
        phone: '(19) 98888-7777',
        password: TEST_PASSWORD,
        profileType: ProfileType.business,
        companyName: 'Padaria do Joao LTDA',
        tradeName: 'Padaria do Joao',
        cnpj: '12.345.678/0001-99',
        ...ADDRESS,
      });

      expect(tx.businessProfile.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'user-2',
          companyName: 'Padaria do Joao LTDA',
          cnpj: '12.345.678/0001-99',
        }),
      });
      expect(tx.individualProfile.create).not.toHaveBeenCalled();
      expect(tx.whatsappContact.upsert).not.toHaveBeenCalled();
    });

    it('recusa e-mail já cadastrado mesmo com outra caixa', async () => {
      const { prisma, service } = createMocks();
      prisma.user.findFirst.mockResolvedValue(userRow());

      const attempt = service.register({
        name: 'Outro',
        email: 'JOAO@EXAMPLE.COM',
        phone: '(19) 99999-9999',
        password: TEST_PASSWORD,
        profileType: ProfileType.individual,
        cpf: CPF,
        ...ADDRESS,
      });

      await expect(attempt).rejects.toThrow('Email já cadastrado');
      // O corpo aponta o campo, para o formulário marcar o erro no lugar certo.
      await expect(attempt).rejects.toMatchObject({
        response: { errors: [{ field: 'email', message: 'Email já cadastrado' }] },
      });
    });

    it('recusa o e-mail antigo de outra conta enquanto o "Não fui eu" vale', async () => {
      const { emailChange, service } = createMocks();
      emailChange.isReserved.mockResolvedValue(true);

      await expect(
        service.register({
          name: 'Outro',
          email: 'antigo@example.com',
          phone: '(19) 99999-9999',
          password: TEST_PASSWORD,
          profileType: ProfileType.individual,
          ...ADDRESS,
        }),
      ).rejects.toMatchObject({
        response: { errors: [{ field: 'email', message: 'Email já cadastrado' }] },
      });
      expect(emailChange.isReserved).toHaveBeenCalledWith('antigo@example.com');
    });

    it('aponta o campo quando o CPF já pertence a outra conta', async () => {
      const { prisma, service } = createMocks();
      prisma.individualProfile.findUnique.mockResolvedValue({ id: 'profile-9' });

      await expect(
        service.register({
          name: 'Outro',
          email: 'outro@example.com',
          phone: '(19) 99999-9999',
          password: TEST_PASSWORD,
          profileType: ProfileType.individual,
          cpf: CPF,
          ...ADDRESS,
        }),
      ).rejects.toMatchObject({
        response: { errors: [{ field: 'cpf', message: 'CPF já cadastrado' }] },
      });
    });
  });

  describe('login', () => {
    it('cria uma sessão com os metadados da requisição', async () => {
      const { prisma, sessions, service } = createMocks();
      prisma.user.findFirst.mockResolvedValue(
        userRow({ passwordHash: await bcrypt.hash(TEST_PASSWORD, 4) }),
      );

      const result = await service.login(
        { email: 'JOAO@example.com', password: TEST_PASSWORD },
        { userAgent: 'jest', ip: '127.0.0.1' },
      );

      expect(sessions.createSession).toHaveBeenCalledWith(
        'user-1',
        { userAgent: 'jest', ip: '127.0.0.1' },
        // Sem "Manter conectado", a sessão é a curta.
        { persistent: false },
      );
      expect(result.tokens).toEqual({ accessToken: 'a', refreshToken: 'r' });
      expect(result.user).not.toHaveProperty('passwordHash');
      expect(result.user.whatsappVerified).toBe(false);
    });

    it('"Manter conectado" pede a sessão persistente', async () => {
      const { prisma, sessions, service } = createMocks();
      prisma.user.findFirst.mockResolvedValue(
        userRow({ passwordHash: await bcrypt.hash(TEST_PASSWORD, 4) }),
      );

      await service.login({ email: 'joao@example.com', password: TEST_PASSWORD, remember: true });

      expect(sessions.createSession).toHaveBeenCalledWith('user-1', {}, { persistent: true });
    });

    it('recusa senha errada sem criar sessão', async () => {
      const { prisma, sessions, service } = createMocks();
      prisma.user.findFirst.mockResolvedValue(
        userRow({ passwordHash: await bcrypt.hash(TEST_PASSWORD, 4) }),
      );

      await expect(
        service.login({ email: 'joao@example.com', password: 'x'.repeat(12) }),
      ).rejects.toThrow('Credenciais inválidas');
      expect(sessions.createSession).not.toHaveBeenCalled();
    });

    it('senha errada vira login_failed na trilha, com a tentativa', async () => {
      const { prisma, securityEvents, service } = createMocks();
      prisma.user.findFirst.mockResolvedValue(
        userRow({ passwordHash: await bcrypt.hash(TEST_PASSWORD, 4) }),
      );

      await expect(
        service.login({ email: 'joao@example.com', password: 'x'.repeat(12) }, { ip: '::1' }),
      ).rejects.toThrow('Credenciais inválidas');
      expect(securityEvents.record).toHaveBeenCalledWith('user-1', 'login_failed', {
        ip: '::1',
        metadata: { tentativa: 1 },
      });
    });

    it('e-mail sem conta: mesma resposta, compara com bcrypt e não grava na trilha', async () => {
      const { securityEvents, service } = createMocks();
      const dummy = jest.spyOn(service as any, 'getDummyHash');

      await expect(
        service.login({ email: 'ninguem@example.com', password: TEST_PASSWORD }),
      ).rejects.toThrow('Credenciais inválidas');
      // A comparação roda mesmo sem conta, contra um hash com o custo das
      // senhas reais: o tempo da resposta não denuncia quem tem cadastro.
      expect(dummy).toHaveBeenCalled();
      await expect(dummy.mock.results[0].value).resolves.toMatch(/^\$2[aby]\$12\$/);
      expect(securityEvents.record).not.toHaveBeenCalled();
    });

    it(`depois de ${LOGIN_MAX_FAILURES} falhas o e-mail é bloqueado, até com a senha certa`, async () => {
      const { prisma, securityEvents, sessions, service } = createMocks();
      prisma.user.findFirst.mockResolvedValue(
        userRow({ passwordHash: await bcrypt.hash(TEST_PASSWORD, 4) }),
      );
      const wrong = { email: 'joao@example.com', password: 'x'.repeat(12) };

      for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
        await expect(service.login(wrong)).rejects.toThrow('Credenciais inválidas');
      }
      await expect(
        service.login({ email: 'JOAO@example.com', password: TEST_PASSWORD }),
      ).rejects.toMatchObject({ status: 429 });
      expect(sessions.createSession).not.toHaveBeenCalled();
      // Uma entrada por falha aceita; o bloqueio não grava nada.
      expect(securityEvents.record).toHaveBeenCalledTimes(LOGIN_MAX_FAILURES);
    });

    it('rajada simultânea: só as primeiras tentativas chegam a comparar a senha', async () => {
      const { prisma, securityEvents, service } = createMocks();
      prisma.user.findFirst.mockResolvedValue(
        userRow({ passwordHash: await bcrypt.hash(TEST_PASSWORD, 4) }),
      );
      const wrong = { email: 'joao@example.com', password: 'x'.repeat(12) };

      const outcomes = await Promise.allSettled(
        Array.from({ length: 12 }, () => service.login(wrong)),
      );

      const statuses = outcomes.map((o) =>
        o.status === 'rejected' ? (o.reason as { getStatus(): number }).getStatus() : 200,
      );
      expect(statuses.filter((s) => s === 401)).toHaveLength(LOGIN_MAX_FAILURES);
      expect(statuses.filter((s) => s === 429)).toHaveLength(12 - LOGIN_MAX_FAILURES);
      expect(prisma.user.findFirst).toHaveBeenCalledTimes(LOGIN_MAX_FAILURES);
      expect(securityEvents.record).toHaveBeenCalledTimes(LOGIN_MAX_FAILURES);
    });

    it('o bloqueio é o mesmo para e-mail sem conta (não revela quem tem cadastro)', async () => {
      const { service } = createMocks();
      const attempt = { email: 'ninguem@example.com', password: TEST_PASSWORD };

      for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
        await expect(service.login(attempt)).rejects.toThrow('Credenciais inválidas');
      }
      await expect(service.login(attempt)).rejects.toMatchObject({
        status: 429,
        response: { message: expect.stringContaining('Muitas tentativas') },
      });
    });

    it('login certo zera as falhas', async () => {
      const { prisma, service } = createMocks();
      prisma.user.findFirst.mockResolvedValue(
        userRow({ passwordHash: await bcrypt.hash(TEST_PASSWORD, 4) }),
      );
      const wrong = { email: 'joao@example.com', password: 'x'.repeat(12) };
      const right = { email: 'joao@example.com', password: TEST_PASSWORD };

      for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) {
        await expect(service.login(wrong)).rejects.toThrow('Credenciais inválidas');
      }
      await service.login(right);
      for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) {
        await expect(service.login(wrong)).rejects.toThrow('Credenciais inválidas');
      }
      await expect(service.login(right)).resolves.toBeTruthy();
    });
  });

  describe('me', () => {
    it('informa se o WhatsApp está verificado', async () => {
      const { prisma, whatsappLink, service } = createMocks();
      prisma.user.findUnique.mockResolvedValue({
        ...userRow(),
        individualProfile: { id: 'p' },
        businessProfile: null,
      });
      whatsappLink.hasLinkedPhone.mockResolvedValue(true);

      const me = await service.me('user-1');

      expect(me).toEqual(
        expect.objectContaining({ id: 'user-1', hasProfile: true, whatsappVerified: true }),
      );
      expect(me).not.toHaveProperty('passwordHash');
    });
  });
});
