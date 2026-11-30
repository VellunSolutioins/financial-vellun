import { createHash } from 'node:crypto';

import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';

import { RedisService } from '../redis/redis.service';

/** Tentativas aceitas por e-mail dentro da janela; a seguinte já é recusada. */
export const LOGIN_MAX_FAILURES = 5;
/** Janela das tentativas, contada a partir da primeira. */
export const LOGIN_FAILURE_WINDOW_MS = 15 * 60_000;
/** Teto do contador em memória, para um ataque com muitos e-mails não crescer sem limite. */
const MEMORY_MAX_KEYS = 10_000;

interface MemoryEntry {
  count: number;
  expiresAt: number;
}

/** Uma tentativa reservada por {@link LoginAttemptsService.consume}. */
export interface LoginAttempt {
  /** Número desta tentativa na janela (1, 2, …). Passou de `LOGIN_MAX_FAILURES`: recusar. */
  attempt: number;
  /** Milissegundos até a janela acabar. */
  retryAfterMs: number;
}

/** Recusa enquanto o e-mail está bloqueado. O texto é o mesmo exista a conta ou não. */
export function tooManyLoginAttempts(retryAfterMs: number): HttpException {
  const minutes = Math.max(1, Math.ceil(retryAfterMs / 60_000));
  return new HttpException(
    {
      statusCode: HttpStatus.TOO_MANY_REQUESTS,
      message: `Muitas tentativas de entrar com este e-mail. Tente de novo em ${minutes} min ou crie uma senha nova em "Esqueci minha senha".`,
      error: 'Too Many Requests',
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

/**
 * Limite de login por e-mail, somado ao limite por IP da rota. Sem ele, quem
 * troca de IP testa senhas de uma conta sem parar.
 *
 * Cada tentativa é **reservada antes** de comparar a senha ({@link consume}):
 * contar só a falha, depois do bcrypt, deixava uma rajada de requisições
 * simultâneas passar inteira pela checagem. O login certo devolve a conta a
 * zero ({@link clear}), assim como redefinir a senha ou desfazer a troca de
 * e-mail.
 *
 * Conta qualquer e-mail, com conta ou sem: assim o bloqueio não revela quem tem
 * cadastro. O contador é compartilhado entre réplicas no Redis, com a chave
 * pelo SHA-256 do e-mail (o Redis não guarda endereços). Se o Redis falhar,
 * conta em memória nesta réplica, como o rate limit.
 */
@Injectable()
export class LoginAttemptsService {
  private readonly logger = new Logger(LoginAttemptsService.name);
  private readonly memory = new Map<string, MemoryEntry>();
  private degraded = false;

  constructor(private readonly redis: RedisService) {}

  /**
   * Reserva uma tentativa de login para o e-mail, de forma atômica. A janela
   * começa na primeira tentativa e não se estende com as seguintes.
   */
  async consume(email: string, now = Date.now()): Promise<LoginAttempt> {
    const key = this.key(email);
    const remote = await this.tryRedis(async (client) => {
      const result = await client
        .multi()
        .set(key, 0, 'PX', LOGIN_FAILURE_WINDOW_MS, 'NX')
        .incr(key)
        .pttl(key)
        .exec();
      const [, incr, pttl] = result ?? [];
      const failed = [incr, pttl].find((reply) => !reply || reply[0]);
      if (failed !== undefined) throw failed?.[0] ?? new Error('Resposta vazia do Redis');
      return {
        attempt: Number(incr![1]),
        retryAfterMs: Math.max(0, Number(pttl![1])),
      };
    });
    if (remote) return remote;

    let entry = this.memoryEntry(key, now);
    if (!entry) {
      if (this.memory.size >= MEMORY_MAX_KEYS) this.pruneMemory(now);
      entry = { count: 0, expiresAt: now + LOGIN_FAILURE_WINDOW_MS };
      this.memory.set(key, entry);
    }
    entry.count += 1;
    return { attempt: entry.count, retryAfterMs: entry.expiresAt - now };
  }

  /** Zera as tentativas do e-mail: login certo, senha redefinida ou troca de e-mail desfeita. */
  async clear(email: string): Promise<void> {
    const key = this.key(email);
    this.memory.delete(key);
    await this.tryRedis((client) => client.del(key));
  }

  private key(email: string): string {
    return `login-fail:${createHash('sha256').update(email.trim().toLowerCase()).digest('hex')}`;
  }

  private memoryEntry(key: string, now: number): MemoryEntry | null {
    const entry = this.memory.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.memory.delete(key);
      return null;
    }
    return entry;
  }

  /** Tira as vencidas; se ainda estiver cheio, as mais antigas (o Map guarda a ordem de inserção). */
  private pruneMemory(now: number): void {
    for (const [key, entry] of this.memory) {
      if (entry.expiresAt <= now) this.memory.delete(key);
    }
    for (const key of this.memory.keys()) {
      if (this.memory.size < MEMORY_MAX_KEYS) break;
      this.memory.delete(key);
    }
  }

  /** Roda no Redis; `null` quando ele não está configurado ou falhou. */
  private async tryRedis<T>(
    run: (client: NonNullable<RedisService['client']>) => Promise<T>,
  ): Promise<T | null> {
    const client = this.redis.client;
    if (!client) return null;
    try {
      const result = await run(client);
      if (this.degraded) {
        this.degraded = false;
        this.logger.log('Limite de login voltou a contar no Redis');
      }
      return result;
    } catch (error) {
      if (!this.degraded) {
        this.degraded = true;
        this.logger.warn(`Limite de login em memória: Redis falhou (${(error as Error).message})`);
      }
      return null;
    }
  }
}
