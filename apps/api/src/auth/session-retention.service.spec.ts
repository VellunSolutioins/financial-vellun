import { SessionRetentionService } from './session-retention.service';

describe('SessionRetentionService', () => {
  it('delega a limpeza e devolve quantas removeu', async () => {
    const sessions = { purgeEnded: jest.fn().mockResolvedValue(3) };
    const service = new SessionRetentionService(sessions as any, {} as any);
    jest.spyOn((service as any).logger, 'log').mockImplementation(() => undefined);

    await expect(service.purgeEnded()).resolves.toBe(3);
  });

  it('também apaga os eventos de login antigos, sem derrubar o processo se falhar', async () => {
    const securityEvents = {
      purgeAccessEvents: jest
        .fn()
        .mockResolvedValueOnce(4)
        .mockRejectedValueOnce(new Error('db fora')),
    };
    const service = new SessionRetentionService({} as any, securityEvents as any);
    jest.spyOn((service as any).logger, 'log').mockImplementation(() => undefined);
    jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);

    await expect(service.purgeAccessEvents()).resolves.toBe(4);
    await expect(service.purgeAccessEvents()).resolves.toBe(0);
  });

  it('não derruba o processo quando a limpeza falha', async () => {
    const sessions = { purgeEnded: jest.fn().mockRejectedValue(new Error('db fora')) };
    const service = new SessionRetentionService(sessions as any, {} as any);
    const logError = jest
      .spyOn((service as any).logger, 'error')
      .mockImplementation(() => undefined);

    await expect(service.purgeEnded()).resolves.toBe(0);
    expect(logError).toHaveBeenCalled();
  });
});
