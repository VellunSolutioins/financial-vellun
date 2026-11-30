import { SessionRetentionService } from './session-retention.service';

describe('SessionRetentionService', () => {
  it('delega a limpeza e devolve quantas removeu', async () => {
    const sessions = { purgeEnded: jest.fn().mockResolvedValue(3) };
    const service = new SessionRetentionService(sessions as any);
    jest.spyOn((service as any).logger, 'log').mockImplementation(() => undefined);

    await expect(service.purgeEnded()).resolves.toBe(3);
  });

  it('não derruba o processo quando a limpeza falha', async () => {
    const sessions = { purgeEnded: jest.fn().mockRejectedValue(new Error('db fora')) };
    const service = new SessionRetentionService(sessions as any);
    const logError = jest
      .spyOn((service as any).logger, 'error')
      .mockImplementation(() => undefined);

    await expect(service.purgeEnded()).resolves.toBe(0);
    expect(logError).toHaveBeenCalled();
  });
});
