import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { EmailChangeService } from './email-change.service';

/**
 * Limpeza diária dos links "Não fui eu" vencidos (docs/011-retencao-e-backups.md).
 * Eles guardam o e-mail antigo, que é dado pessoal; os usados já saem na hora.
 *
 * Com mais de uma réplica, o `@Cron` dispara em todas; o `deleteMany` é
 * idempotente.
 */
@Injectable()
export class EmailChangeRetentionService {
  private readonly logger = new Logger(EmailChangeRetentionService.name);

  constructor(private readonly emailChange: EmailChangeService) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async purgeExpired(): Promise<number> {
    try {
      const removidos = await this.emailChange.purgeExpired();
      if (removidos > 0) {
        this.logger.log(`Links "Não fui eu" vencidos removidos: ${removidos}`);
      }
      return removidos;
    } catch (error) {
      this.logger.error(
        'Falha ao remover links "Não fui eu" vencidos',
        error instanceof Error ? error.stack : undefined,
      );
      return 0;
    }
  }
}
