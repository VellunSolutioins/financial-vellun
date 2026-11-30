import { BadRequestException, NotFoundException } from '@nestjs/common';

import { AuthController } from './auth.controller';

const CURRENT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function createController() {
  const sessions = {
    listActive: jest.fn(),
    revokeOwnSession: jest.fn().mockResolvedValue(true),
  };
  const securityEvents = { record: jest.fn().mockResolvedValue(undefined) };
  const controller = new AuthController(
    {} as any,
    sessions as any,
    securityEvents as any,
    {} as any,
    {} as any,
  );
  const req = {
    user: { id: 'user-1', sessionId: CURRENT },
    ip: '203.0.113.7',
    headers: { 'user-agent': 'jest' },
  } as any;
  return { controller, sessions, securityEvents, req };
}

describe('AuthController — aparelhos conectados', () => {
  it('lista com o resumo do aparelho e marca o deste navegador, sem IP nem User-Agent', async () => {
    const { controller, sessions, req } = createController();
    const when = new Date('2026-12-01T12:00:00Z');
    sessions.listActive.mockResolvedValue([
      {
        id: CURRENT,
        userAgent: CHROME_WINDOWS,
        createdAt: when,
        lastUsedAt: when,
        persistent: true,
      },
      { id: OTHER, userAgent: null, createdAt: when, lastUsedAt: when, persistent: false },
    ]);

    const list = await controller.listSessions(req);

    expect(sessions.listActive).toHaveBeenCalledWith('user-1');
    expect(list).toEqual([
      {
        id: CURRENT,
        browser: 'Chrome',
        os: 'Windows',
        mobile: false,
        createdAt: when,
        lastUsedAt: when,
        persistent: true,
        current: true,
      },
      {
        id: OTHER,
        browser: null,
        os: null,
        mobile: false,
        createdAt: when,
        lastUsedAt: when,
        persistent: false,
        current: false,
      },
    ]);
    expect(JSON.stringify(list)).not.toContain('Mozilla');
  });

  it('desconecta outro aparelho e registra na trilha', async () => {
    const { controller, sessions, securityEvents, req } = createController();

    await controller.revokeSession(OTHER, req);

    expect(sessions.revokeOwnSession).toHaveBeenCalledWith('user-1', OTHER);
    expect(securityEvents.record).toHaveBeenCalledWith('user-1', 'session_revoked', {
      ip: '203.0.113.7',
      userAgent: 'jest',
      metadata: { sessionId: OTHER },
    });
  });

  it('o deste navegador não sai por aqui', async () => {
    const { controller, sessions, req } = createController();

    await expect(controller.revokeSession(CURRENT, req)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(sessions.revokeOwnSession).not.toHaveBeenCalled();
  });

  it('sessão de outra conta ou já encerrada: 404, sem registrar', async () => {
    const { controller, sessions, securityEvents, req } = createController();
    sessions.revokeOwnSession.mockResolvedValue(false);

    await expect(controller.revokeSession(OTHER, req)).rejects.toBeInstanceOf(NotFoundException);
    expect(securityEvents.record).not.toHaveBeenCalled();
  });
});
