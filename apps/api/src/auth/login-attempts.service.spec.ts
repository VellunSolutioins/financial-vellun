import {
  LOGIN_FAILURE_WINDOW_MS,
  LOGIN_MAX_FAILURES,
  LoginAttemptsService,
  tooManyLoginAttempts,
} from './login-attempts.service';

const EMAIL = 'joao@example.com';

function inMemory() {
  return new LoginAttemptsService({ client: null } as any);
}

describe('LoginAttemptsService', () => {
  it(`bloqueia na ${LOGIN_MAX_FAILURES}ª falha, pelo resto da janela`, async () => {
    const attempts = inMemory();
    const start = 1_000_000;

    for (let i = 1; i < LOGIN_MAX_FAILURES; i++) {
      await expect(attempts.recordFailure(EMAIL, start)).resolves.toBe(i);
      await expect(attempts.blockedFor(EMAIL, start)).resolves.toBe(0);
    }
    await attempts.recordFailure(EMAIL, start + 60_000);

    // A janela conta da primeira falha, não da última.
    await expect(attempts.blockedFor(EMAIL, start + 60_000)).resolves.toBe(
      LOGIN_FAILURE_WINDOW_MS - 60_000,
    );
    await expect(attempts.blockedFor(EMAIL, start + LOGIN_FAILURE_WINDOW_MS)).resolves.toBe(0);
  });

  it('cada e-mail tem o seu contador', async () => {
    const attempts = inMemory();
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await attempts.recordFailure(EMAIL);

    await expect(attempts.blockedFor('maria@example.com')).resolves.toBe(0);
  });

  it('clear zera as falhas', async () => {
    const attempts = inMemory();
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await attempts.recordFailure(EMAIL);

    await attempts.clear(EMAIL);

    await expect(attempts.blockedFor(EMAIL)).resolves.toBe(0);
    await expect(attempts.recordFailure(EMAIL)).resolves.toBe(1);
  });

  it('conta no Redis, com a chave pelo hash do e-mail e a janela fixa', async () => {
    const commands: unknown[][] = [];
    const multi = {
      set: (...args: unknown[]) => (commands.push(['set', ...args]), multi),
      incr: (...args: unknown[]) => (commands.push(['incr', ...args]), multi),
      exec: async () => [
        [null, 'OK'],
        [null, 3],
      ],
    };
    const attempts = new LoginAttemptsService({ client: { multi: () => multi } } as any);

    await expect(attempts.recordFailure(EMAIL)).resolves.toBe(3);

    const [set, incr] = commands;
    expect(set).toEqual(['set', expect.any(String), 0, 'PX', LOGIN_FAILURE_WINDOW_MS, 'NX']);
    expect(incr).toEqual(['incr', set[1]]);
    // O Redis não guarda o endereço.
    expect(set[1]).toMatch(/^login-fail:[a-f0-9]{64}$/);
    expect(String(set[1])).not.toContain('joao');
  });

  it('com o Redis fora, cai para a memória sem lançar', async () => {
    const down = new Error('Connection is closed');
    const client = {
      multi: () => ({ set: () => ({ incr: () => ({ exec: () => Promise.reject(down) }) }) }),
      get: () => Promise.reject(down),
      pttl: () => Promise.reject(down),
      del: () => Promise.reject(down),
    };
    const attempts = new LoginAttemptsService({ client } as any);
    jest.spyOn((attempts as any).logger, 'warn').mockImplementation(() => undefined);

    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await attempts.recordFailure(EMAIL);

    await expect(attempts.blockedFor(EMAIL)).resolves.toBeGreaterThan(0);
    await expect(attempts.clear(EMAIL)).resolves.toBeUndefined();
  });

  it('a mensagem arredonda para cima, em minutos', () => {
    const error = tooManyLoginAttempts(61_000);
    expect(error.getStatus()).toBe(429);
    expect((error.getResponse() as { message: string }).message).toContain('2 min');
  });
});
