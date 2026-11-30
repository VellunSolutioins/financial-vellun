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
  it('numera as tentativas na janela, que conta da primeira', async () => {
    const attempts = inMemory();
    const start = 1_000_000;

    for (let i = 1; i <= LOGIN_MAX_FAILURES; i++) {
      await expect(attempts.consume(EMAIL, start)).resolves.toMatchObject({ attempt: i });
    }
    // A janela não se estende com as tentativas seguintes.
    await expect(attempts.consume(EMAIL, start + 60_000)).resolves.toEqual({
      attempt: LOGIN_MAX_FAILURES + 1,
      retryAfterMs: LOGIN_FAILURE_WINDOW_MS - 60_000,
    });
    // Acabada a janela, recomeça.
    await expect(attempts.consume(EMAIL, start + LOGIN_FAILURE_WINDOW_MS)).resolves.toMatchObject({
      attempt: 1,
    });
  });

  it('cada e-mail tem o seu contador, sem diferenciar maiúsculas', async () => {
    const attempts = inMemory();
    await attempts.consume(EMAIL);
    await expect(attempts.consume(' JOAO@example.com')).resolves.toMatchObject({ attempt: 2 });
    await expect(attempts.consume('maria@example.com')).resolves.toMatchObject({ attempt: 1 });
  });

  it('clear zera as tentativas', async () => {
    const attempts = inMemory();
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await attempts.consume(EMAIL);

    await attempts.clear(EMAIL);

    await expect(attempts.consume(EMAIL)).resolves.toMatchObject({ attempt: 1 });
  });

  it('conta no Redis numa transação só, com a chave pelo hash do e-mail', async () => {
    const commands: unknown[][] = [];
    const multi = {
      set: (...args: unknown[]) => (commands.push(['set', ...args]), multi),
      incr: (...args: unknown[]) => (commands.push(['incr', ...args]), multi),
      pttl: (...args: unknown[]) => (commands.push(['pttl', ...args]), multi),
      exec: async () => [
        [null, 'OK'],
        [null, 3],
        [null, 600_000],
      ],
    };
    const attempts = new LoginAttemptsService({ client: { multi: () => multi } } as any);

    await expect(attempts.consume(EMAIL)).resolves.toEqual({ attempt: 3, retryAfterMs: 600_000 });

    const [set, incr, pttl] = commands;
    expect(set).toEqual(['set', expect.any(String), 0, 'PX', LOGIN_FAILURE_WINDOW_MS, 'NX']);
    expect(incr).toEqual(['incr', set[1]]);
    expect(pttl).toEqual(['pttl', set[1]]);
    // O Redis não guarda o endereço.
    expect(set[1]).toMatch(/^login-fail:[a-f0-9]{64}$/);
  });

  it('com o Redis fora, cai para a memória sem lançar', async () => {
    const down = new Error('Connection is closed');
    const chain = {
      set: () => chain,
      incr: () => chain,
      pttl: () => chain,
      exec: () => Promise.reject(down),
    };
    const client = { multi: () => chain, del: () => Promise.reject(down) };
    const attempts = new LoginAttemptsService({ client } as any);
    jest.spyOn((attempts as any).logger, 'warn').mockImplementation(() => undefined);

    for (let i = 1; i <= LOGIN_MAX_FAILURES + 1; i++) {
      await expect(attempts.consume(EMAIL)).resolves.toMatchObject({ attempt: i });
    }
    await expect(attempts.clear(EMAIL)).resolves.toBeUndefined();
  });

  it('a mensagem arredonda para cima, em minutos', () => {
    const error = tooManyLoginAttempts(61_000);
    expect(error.getStatus()).toBe(429);
    expect((error.getResponse() as { message: string }).message).toContain('2 min');
  });
});
