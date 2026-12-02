import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';

import { OpsAuthGuard } from '../auth/guards/ops-auth.guard';
import { OpsRolesGuard } from '../auth/guards/ops-roles.guard';
import { Paginated } from '../failures/ops-failures-query.service';
import { ListAccountEventsDto } from './dto/list-account-events.dto';
import {
  AccountEventEntry,
  KNOWN_ACCOUNT_EVENT_FIELDS,
  OpsWhatsappEventsService,
} from './ops-whatsapp-events.service';

/**
 * Leitura dos eventos da conta do WhatsApp no painel de operações.
 *
 * Aberta a **qualquer operador ativo**: os eventos só trazem dados da conta da
 * empresa (número, nome de exibição, decisões da Meta), nenhum dado de usuário
 * final — não há o que mascarar.
 */
@ApiExcludeController()
@Controller('ops/whatsapp-events')
@UseGuards(OpsAuthGuard, OpsRolesGuard)
export class OpsWhatsappEventsController {
  constructor(private readonly events: OpsWhatsappEventsService) {}

  @Get()
  list(@Query() filtros: ListAccountEventsDto): Promise<Paginated<AccountEventEntry>> {
    return this.events.list(filtros);
  }

  /** Tipos conhecidos, para montar o filtro. */
  @Get('vocabulary')
  vocabulary(): { fields: string[] } {
    return { fields: [...KNOWN_ACCOUNT_EVENT_FIELDS] };
  }
}
