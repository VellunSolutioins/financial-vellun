import { EmailChangeService, REVERT_TOKEN_TTL_DAYS } from './email-change.service';
import { hashResetToken } from './password-reset.service';

function createService() {
  const prisma = {
    emailChangeRevertToken: { findUnique: jest.fn(), findFirst: jest.fn() },
  };
  const mail = { sendEmailChanged: jest.fn().mockResolvedValue(undefined) };
  const config = { get: jest.fn().mockReturnValue('https://app.example.com/') };
  const service = new EmailChangeService(
    prisma as any,
    {} as any,
    { record: jest.fn() } as any,
    mail as any,
    config as any,
    { notify: jest.fn() } as any,
    { clear: jest.fn() } as any,
  );
  return { prisma, mail, service };
}

describe('EmailChangeService', () => {
  it('cria o link guardando só o hash, com validade de 7 dias', async () => {
    const { service } = createService();
    const tx = { emailChangeRevertToken: { create: jest.fn() } };
    const now = new Date('2026-12-01T12:00:00Z');

    const token = await service.issueRevertToken(tx as any, 'user-1', 'joao@example.com', now);

    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(tx.emailChangeRevertToken.create).toHaveBeenCalledWith({
      data: {
        userId: 'user-1',
        tokenHash: hashResetToken(token),
        previousEmail: 'joao@example.com',
        expiresAt: new Date('2026-12-08T12:00:00Z'),
      },
    });
  });

  it('avisa o endereço antigo, com o novo mascarado e o token no fragmento', async () => {
    const { mail, service } = createService();
    const changedAt = new Date('2026-12-01T12:00:00Z');

    await service.send({
      previousEmail: 'joao@example.com',
      newEmail: 'novo.endereco@example.org',
      name: 'Joao',
      token: 'a'.repeat(64),
      changedAt,
    });

    expect(mail.sendEmailChanged).toHaveBeenCalledWith({
      to: 'joao@example.com',
      name: 'Joao',
      newEmailMasked: 'n***@example.org',
      changedAt,
      revertUrl: `https://app.example.com/recuperar-conta#token=${'a'.repeat(64)}`,
      revertValidDays: REVERT_TOKEN_TTL_DAYS,
    });
  });

  it('notify não propaga falha de envio: só registra', async () => {
    const { mail, service } = createService();
    mail.sendEmailChanged.mockRejectedValue(new Error('Resend fora'));
    const logError = jest
      .spyOn((service as any).logger, 'error')
      .mockImplementation(() => undefined);

    expect(() =>
      service.notify({ previousEmail: 'a@b.com', newEmail: 'c@d.com', name: 'A', token: 't' }),
    ).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
    expect(logError).toHaveBeenCalledWith(
      'Falha ao enviar o aviso de e-mail trocado',
      expect.any(String),
    );
  });

  it('link inexistente responde no campo token', async () => {
    const { prisma, service } = createService();
    prisma.emailChangeRevertToken.findUnique.mockResolvedValue(null);

    await expect(service.revert('b'.repeat(64), 'p'.repeat(12))).rejects.toMatchObject({
      response: { errors: [{ field: 'token' }] },
    });
  });
});
