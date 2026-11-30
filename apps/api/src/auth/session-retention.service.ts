import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { SecurityEventsService } from '../security-events/security-events.service';
import { SessionService } from './session.service';

/**
 * Limpeza diária das sessões encerradas e dos eventos de login antigos
 * (docs/011-retencao-e-backups.md): os dois guardam IP e navegador, e sem este
 * job as linhas ficavam para sempre.
 *
 * Com mais de uma réplica, o `@Cron` dispara em todas; tudo bem, o
 * `deleteMany` é idempotente e a segunda execução não encontra nada.
 */
@Injectable()
export class SessionRetentionService {
  private readonly logger = new Logger(SessionRetentionService.name);

  constructor(
    private readonly sessions: SessionService,
    private readonly securityEvents: SecurityEventsService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async purgeEnded(): Promise<number> {
    try {
      const removidas = await this.sessions.purgeEnded();
      if (removidas > 0) this.logger.log(`Sessões encerradas removidas: ${removidas}`);
      return removidas;
    } catch (error) {
      // O pior efeito de falhar é a tabela crescer até a próxima execução.
      this.logger.error(
        'Falha ao remover sessões encerradas',
        error instanceof Error ? error.stack : undefined,
      );
      return 0;
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async purgeAccessEvents(): Promise<number> {
    try {
      const removidos = await this.securityEvents.purgeAccessEvents();
      if (removidos > 0) this.logger.log(`Eventos de login antigos removidos: ${removidos}`);
      return removidos;
    } catch (error) {
      this.logger.error(
        'Falha ao remover eventos de login antigos',
        error instanceof Error ? error.stack : undefined,
      );
      return 0;
    }
  }
}
