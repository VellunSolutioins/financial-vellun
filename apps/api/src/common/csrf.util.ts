import { randomBytes } from 'node:crypto';

import { CookieOptions, Response } from 'express';

export const CSRF_COOKIE = 'csrf_token';
export const CSRF_HEADER = 'x-csrf-token';

const CSRF_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Domínio do cookie CSRF (`CSRF_COOKIE_DOMAIN`, ex. `zeloo.app.br`).
 *
 * O site (`zeloo.app.br`) e a API (`api.zeloo.app.br`) ficam em hosts
 * diferentes. Sem `Domain`, o cookie pertence só à API e o JavaScript do site
 * não consegue lê-lo: o double-submit nunca acontece e o guard decide só pela
 * origem. Com o domínio pai, o site lê o token e o ecoa no cabeçalho.
 *
 * Só o `csrf_token` recebe o domínio: os cookies de sessão continuam presos à
 * API. Vazio (dev, testes): host da API, como antes. Um valor que não cubra o
 * host da API é recusado pelo navegador, e o guard volta a decidir pela origem.
 */
export function csrfCookieDomain(): string | undefined {
  const domain = process.env.CSRF_COOKIE_DOMAIN?.trim().replace(/^\./, '');
  return domain || undefined;
}

/**
 * Emite o token CSRF como cookie **legível por JS** (não HttpOnly) para o
 * esquema double-submit: o frontend lê o cookie e ecoa no header
 * `x-csrf-token`; o {@link CsrfGuard} compara os dois.
 */
export function issueCsrfCookie(res: Response, baseOptions: CookieOptions): void {
  const token = randomBytes(32).toString('hex');
  const options: CookieOptions = { ...baseOptions, httpOnly: false };
  const domain = csrfCookieDomain();
  res.cookie(CSRF_COOKIE, token, {
    ...options,
    ...(domain ? { domain } : {}),
    maxAge: CSRF_COOKIE_MAX_AGE_MS,
  });
  // O cookie antigo, preso ao host da API, é outro cookie (sem `Domain`). Com
  // os dois, a API leria um e o site ecoaria o outro: ele sai aqui.
  if (domain) res.clearCookie(CSRF_COOKIE, options);
}

/** Apaga o token CSRF, com e sem o domínio compartilhado. */
export function clearCsrfCookie(res: Response, baseOptions: CookieOptions): void {
  const options: CookieOptions = { ...baseOptions, httpOnly: false };
  res.clearCookie(CSRF_COOKIE, options);
  const domain = csrfCookieDomain();
  if (domain) res.clearCookie(CSRF_COOKIE, { ...options, domain });
}
