import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsISO8601, IsObject, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Evento da conta do WhatsApp, como o consumer do agente o entrega.
 *
 * Espelha `WhatsappAccountEventV1` (`apps/ai-agent/src/messaging/contracts.py`).
 * O agente não fala com o Postgres — ele passa por aqui.
 */
export class RecordAccountEventDto {
  @ApiProperty({ description: 'Gerado pelo webhook do agente; chave de idempotência.' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  eventId!: string;

  @ApiProperty({ description: '`changes[].field` da Meta, ex.: `phone_number_name_update`.' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  field!: string;

  @ApiPropertyOptional({ description: '`entry[].id`: a conta do WhatsApp Business.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  wabaId?: string;

  @ApiProperty({ description: '`changes[].value`, íntegro.' })
  @IsObject()
  value!: Record<string, unknown>;

  @ApiProperty()
  @IsISO8601()
  receivedAt!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  correlationId?: string;
}
