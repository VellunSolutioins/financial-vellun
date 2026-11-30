import { CSRF_COOKIE, clearCsrfCookie, csrfCookieDomain, issueCsrfCookie } from './csrf.util';

const BASE = { httpOnly: true, sameSite: 'lax' as const, secure: true };

function fakeResponse() {
  return { cookie: jest.fn(), clearCookie: jest.fn() };
}

describe('cookie CSRF', () => {
  const env = { ...process.env };

  afterEach(() => {
    process.env = { ...env };
  });

  it('sem CSRF_COOKIE_DOMAIN, fica no host da API (como antes)', () => {
    delete process.env.CSRF_COOKIE_DOMAIN;
    const res = fakeResponse();

    issueCsrfCookie(res as any, BASE);

    const [name, token, options] = res.cookie.mock.calls[0];
    expect(name).toBe(CSRF_COOKIE);
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(options).toMatchObject({ httpOnly: false, sameSite: 'lax', secure: true });
    expect(options).not.toHaveProperty('domain');
    expect(res.clearCookie).not.toHaveBeenCalled();
  });

  it('com o domínio, o site consegue ler o token, e o cookie antigo da API sai', () => {
    process.env.CSRF_COOKIE_DOMAIN = '.zeloo.app.br';
    const res = fakeResponse();

    issueCsrfCookie(res as any, BASE);

    expect(res.cookie.mock.calls[0][2]).toMatchObject({ domain: 'zeloo.app.br', httpOnly: false });
    // O antigo, sem `Domain`, é apagado na mesma resposta.
    expect(res.clearCookie).toHaveBeenCalledWith(CSRF_COOKIE, { ...BASE, httpOnly: false });
  });

  it('apagar remove as duas versões', () => {
    process.env.CSRF_COOKIE_DOMAIN = 'zeloo.app.br';
    const res = fakeResponse();

    clearCsrfCookie(res as any, BASE);

    expect(res.clearCookie).toHaveBeenCalledWith(CSRF_COOKIE, { ...BASE, httpOnly: false });
    expect(res.clearCookie).toHaveBeenCalledWith(CSRF_COOKIE, {
      ...BASE,
      httpOnly: false,
      domain: 'zeloo.app.br',
    });
  });

  it('valor vazio conta como ausente', () => {
    process.env.CSRF_COOKIE_DOMAIN = '  ';
    expect(csrfCookieDomain()).toBeUndefined();
  });
});
