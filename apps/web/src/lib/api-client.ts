import type { ApiError, ApiFieldError, PaginatedResponse } from '@financial-vellun/shared';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

// Endpoints de autenticação não devem disparar refresh-em-401:
// - login/register: 401 = credenciais inválidas (deve aparecer ao usuário);
// - refresh/logout: 401 = sessão realmente encerrada;
// - forgot/reset-password e "Não fui eu": rotas públicas, não dependem de sessão.
const NO_REFRESH_PATHS = [
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/logout',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/email-change/revert',
];

export class ApiClientError extends Error {
  /** Mensagens uma a uma; `message` é a junção delas, para exibir em uma linha. */
  public readonly messages: string[];

  constructor(
    public readonly statusCode: number,
    message: string | string[],
    public readonly error: string,
    public readonly code?: string,
    /** Campo de cada mensagem, quando a API informa (validação e valores já em uso). */
    public readonly fieldErrors: ApiFieldError[] = [],
  ) {
    const messages = Array.isArray(message) ? message : [message];
    super(messages.join('; '));
    this.name = 'ApiClientError';
    this.messages = messages;
  }
}

const BILLING_PATH = '/app/conta/assinatura';
const DASHBOARD_PATH = '/app/pessoal/dashboard';
const CSRF_COOKIE = 'csrf_token';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Lê o token CSRF do cookie (double-submit) para ecoar no header. */
function readCsrfToken(): string | undefined {
  if (typeof document === 'undefined') return undefined;
  return document.cookie
    .split('; ')
    .find((c) => c.startsWith(`${CSRF_COOKIE}=`))
    ?.split('=')[1];
}

/**
 * Disparado no `window` quando uma chamada autenticada recebe 401 mesmo depois
 * de tentar renovar a sessão: ela acabou (sair de todos, senha trocada, prazo
 * máximo, reuso de token). O `AuthProvider` escuta e leva ao login; sem ele, a
 * tela ficava aberta mostrando erros até a pessoa recarregar.
 */
export const SESSION_EXPIRED_EVENT = 'zeloo-session-expired';

function notifySessionExpired() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
}

// Dedup: um único refresh em voo é compartilhado por requests concorrentes.
let refreshPromise: Promise<boolean> | null = null;

function tryRefresh(): Promise<boolean> {
  if (!refreshPromise) {
    const csrfToken = readCsrfToken();
    refreshPromise = fetch(`${API_URL}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: csrfToken ? { 'x-csrf-token': csrfToken } : undefined,
    })
      .then((r) => r.ok)
      .catch(() => false);
    void refreshPromise.finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

async function request<T>(path: string, options?: RequestInit, retry = true): Promise<T> {
  const method = (options?.method ?? 'GET').toUpperCase();
  const csrfToken = SAFE_METHODS.has(method) ? undefined : readCsrfToken();

  // `Content-Type` só quando há corpo: num GET ele não diz nada e transforma a
  // chamada em "não simples" para o CORS, o que custa um OPTIONS antes de cada
  // leitura (web e API ficam em origens diferentes).
  const res = await fetch(`${API_URL}${path}`, {
    credentials: 'include',
    ...options,
    headers: {
      ...(options?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
      ...options?.headers,
    },
  });

  // Access token expirado: tenta renovar via refresh_token e refaz a chamada uma vez.
  if (res.status === 401 && retry && !NO_REFRESH_PATHS.some((p) => path.startsWith(p))) {
    if (await tryRefresh()) {
      return request<T>(path, options, false);
    }
    // A renovação falhou: a sessão acabou. Quem decide o que fazer é o
    // AuthProvider (só age se havia alguém logado; visitante, não).
    //
    // Um 401 da chamada **repetida**, com a sessão recém-renovada, não é fim de
    // sessão: a API também responde 401 a "senha atual incorreta". Esse volta
    // como erro comum, para a tela mostrar.
    notifySessionExpired();
  }

  if (!res.ok) {
    const err = (await res.json()) as ApiError & { code?: string };

    // Assinatura ausente: redireciona para a área de billing (a API é a fonte
    // de verdade). Evita loop se já estivermos na própria página de assinatura.
    if (
      res.status === 403 &&
      err.code === 'SUBSCRIPTION_REQUIRED' &&
      typeof window !== 'undefined' &&
      !window.location.pathname.startsWith(BILLING_PATH)
    ) {
      window.location.assign(`${BILLING_PATH}?status=required`);
    }

    // Funcionalidade desligada no /ops com a página já aberta: volta ao
    // dashboard. O recarregamento também atualiza as flags do menu.
    if (
      res.status === 403 &&
      err.code === 'FEATURE_DISABLED' &&
      typeof window !== 'undefined' &&
      !window.location.pathname.startsWith(DASHBOARD_PATH)
    ) {
      window.location.assign(DASHBOARD_PATH);
    }

    throw new ApiClientError(err.statusCode, err.message, err.error, err.code, err.errors);
  }

  // 204 não tem corpo: `res.json()` lançaria, e a ação que deu certo pareceria erro.
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const apiClient = {
  get: <T>(path: string, init?: RequestInit) => request<T>(path, { ...init, method: 'GET' }),
  post: <T>(path: string, body: unknown, init?: RequestInit) =>
    request<T>(path, { ...init, method: 'POST', body: JSON.stringify(body) }),
  patch: <T>(path: string, body: unknown, init?: RequestInit) =>
    request<T>(path, { ...init, method: 'PATCH', body: JSON.stringify(body) }),
  delete: <T>(path: string, init?: RequestInit) => request<T>(path, { ...init, method: 'DELETE' }),
};

export type { PaginatedResponse, ApiError, ApiFieldError };
