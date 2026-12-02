import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';

import { InternalApiKeyGuard } from '../../internal/guards/internal-api-key.guard';
import { RecordAccountEventDto } from './dto/record-account-event.dto';
import { OpsWhatsappEventsService, RecordResult } from './ops-whatsapp-events.service';

/**
 * Porta de entrada dos eventos da conta do WhatsApp, chamada pelo consumer do
 * agente (`whatsapp.account_events.v1`).
 *
 * Server-to-server, com a chave interna compartilhada, como o catálogo de
 * falhas. `@SkipThrottle` pelo mesmo motivo: ser limitado aqui faria o consumer
 * devolver o evento à fila e ficar em retry.
 */
@ApiExcludeController()
@SkipThrottle()
@Controller('internal/ops/whatsapp-account-events')
@UseGuards(InternalApiKeyGuard)
export class OpsWhatsappEventsInternalController {
  constructor(private readonly events: OpsWhatsappEventsService) {}

  @Post()
  record(@Body() dto: RecordAccountEventDto): Promise<RecordResult> {
    return this.events.record({
      eventId: dto.eventId,
      field: dto.field,
      wabaId: dto.wabaId ?? null,
      value: dto.value,
      receivedAt: dto.receivedAt,
      correlationId: dto.correlationId ?? null,
    });
  }
}
