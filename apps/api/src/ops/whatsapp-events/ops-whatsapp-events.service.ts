import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { Paginated } from '../failures/ops-failures-query.service';
import { ListAccountEventsDto } from './dto/list-account-events.dto';

/**
 * Tipos de evento que o painel conhece, para montar o filtro.
 *
 * Vem do código, não de um `SELECT DISTINCT`, pelo mesmo motivo da auditoria:
 * um tipo não pode sumir do filtro justamente enquanto nunca aconteceu. Um tipo
 * fora da lista continua sendo gravado e listado — só não aparece no filtro.
 */
export const KNOWN_ACCOUNT_EVENT_FIELDS = [
  'phone_number_name_update',
  'phone_number_quality_update',
  'account_update',
  'account_review_update',
  'account_alerts',
  'business_capability_update',
  'message_template_status_update',
] as const;

export interface RecordAccountEventInput {
  eventId: string;
  field: string;
  wabaId?: string | null;
  value: Record<string, unknown>;
  receivedAt: string;
  correlationId?: string | null;
}

export interface RecordResult {
  id: string;
  duplicate: boolean;
}

export interface AccountEventEntry {
  id: string;
  field: string;
  wabaId: string | null;
  phoneNumber: string | null;
  decision: string | null;
  requestedName: string | null;
  rejectionReason: string | null;
  value: Prisma.JsonValue;
  correlationId: string | null;
  receivedAt: Date;
}

const LIST_SELECT = {
  id: true,
  field: true,
  wabaId: true,
  phoneNumber: true,
  decision: true,
  requestedName: true,
  rejectionReason: true,
  value: true,
  correlationId: true,
  receivedAt: true,
} satisfies Prisma.OpsWhatsappAccountEventSelect;

/** Campos de destaque extraídos do `value`, que tem formato próprio por `field`. */
export interface AccountEventHighlights {
  phoneNumber: string | null;
  decision: string | null;
  requestedName: string | null;
  rejectionReason: string | null;
}

/**
 * Extrai os campos que a lista mostra sem abrir o JSON.
 *
 * Tolerante de propósito: a Meta muda nomes entre versões da API
 * (`requested_verified_name` / `requested_name`, `decision` / `event`), e um
 * formato novo não pode derrubar a gravação — no pior caso o destaque fica vazio
 * e o `value` íntegro continua lá.
 */
export function extractHighlights(value: Record<string, unknown>): AccountEventHighlights {
  return {
    phoneNumber: firstString(value, ['display_phone_number', 'phone_number']),
    decision: firstString(value, ['decision', 'event', 'current_limit']),
    requestedName: firstString(value, ['requested_verified_name', 'requested_name']),
    rejectionReason: firstString(value, ['rejection_reason', 'reason']),
  };
}

function firstString(value: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const found = value[key];
    if (typeof found === 'string' && found.trim()) return found.trim().slice(0, 500);
  }
  return null;
}

@Injectable()
export class OpsWhatsappEventsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Grava um evento vindo do agente. **Idempotente** por `eventId`: o consumer
   * pode reentregar a mesma mensagem (um `nack` depois de uma gravação que
   * expirou por timeout), e sem isso o evento apareceria duas vezes.
   */
  async record(input: RecordAccountEventInput): Promise<RecordResult> {
    const existing = await this.prisma.opsWhatsappAccountEvent.findUnique({
      where: { eventId: input.eventId },
      select: { id: true },
    });
    if (existing) return { id: existing.id, duplicate: true };

    try {
      const created = await this.prisma.opsWhatsappAccountEvent.create({
        data: {
          eventId: input.eventId,
          field: input.field,
          wabaId: input.wabaId ?? null,
          ...extractHighlights(input.value),
          value: input.value as Prisma.InputJsonValue,
          correlationId: input.correlationId ?? null,
          receivedAt: new Date(input.receivedAt),
        },
        select: { id: true },
      });
      return { id: created.id, duplicate: false };
    } catch (error) {
      // Corrida entre duas entregas da mesma mensagem: a outra ganhou.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const row = await this.prisma.opsWhatsappAccountEvent.findUnique({
          where: { eventId: input.eventId },
          select: { id: true },
        });
        if (row) return { id: row.id, duplicate: true };
      }
      throw error;
    }
  }

  async list(filtros: ListAccountEventsDto): Promise<Paginated<AccountEventEntry>> {
    const page = filtros.page ?? 1;
    const pageSize = filtros.pageSize ?? 10;
    const where = buildWhere(filtros);

    const [items, total] = await this.prisma.$transaction([
      this.prisma.opsWhatsappAccountEvent.findMany({
        where,
        select: LIST_SELECT,
        orderBy: { receivedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.opsWhatsappAccountEvent.count({ where }),
    ]);

    return { items, total, page, pageSize };
  }
}

function buildWhere(filtros: ListAccountEventsDto): Prisma.OpsWhatsappAccountEventWhereInput {
  const where: Prisma.OpsWhatsappAccountEventWhereInput = {};
  if (filtros.field) where.field = filtros.field;
  if (filtros.from || filtros.to) {
    where.receivedAt = {
      ...(filtros.from ? { gte: new Date(filtros.from) } : {}),
      ...(filtros.to ? { lte: new Date(filtros.to) } : {}),
    };
  }
  return where;
}
