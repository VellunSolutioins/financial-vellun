'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';

import { JsonBlock } from '@/components/ops/json-block';
import { formatAge, formatDateTime } from '@/components/ops/ops-format';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Pagination } from '@/components/ui/pagination';
import { Select } from '@/components/ui/select';
import { useOpsList } from '@/hooks/use-ops-list';
import { opsApiClient } from '@/lib/ops-api-client';
import {
  whatsappDecisionLabels,
  whatsappEventFieldLabels,
  whatsappRejectionReasonLabels,
  type WhatsappAccountEvent,
} from '@/lib/ops-types';

const CAMPOS = ['field', 'from', 'to'] as const;
type Campo = (typeof CAMPOS)[number];
type Filtros = Record<Campo, string>;

const VAZIO: Filtros = { field: '', from: '', to: '' };

const decisionVariants: Record<string, BadgeProps['variant']> = {
  APPROVED: 'success',
  REJECTED: 'destructive',
  DEFERRED: 'warning',
  PENDING: 'warning',
};

/**
 * Um evento em cartão, não em linha de tabela.
 *
 * São poucos eventos, cada um com texto longo (o motivo da rejeição e a
 * explicação dele): em cartão o conteúdo quebra linha naturalmente em telas
 * estreitas, sem rolagem horizontal.
 */
function EventoCard({ evento }: { evento: WhatsappAccountEvent }) {
  const [aberto, setAberto] = useState(false);
  const tipo = whatsappEventFieldLabels[evento.field] ?? evento.field;
  const explicacao = evento.rejectionReason
    ? whatsappRejectionReasonLabels[evento.rejectionReason]
    : undefined;

  return (
    <li className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">{tipo}</p>
          <p className="break-all text-xs text-muted-foreground">{evento.field}</p>
        </div>
        {evento.decision && (
          <Badge variant={decisionVariants[evento.decision] ?? 'secondary'}>
            {whatsappDecisionLabels[evento.decision] ?? evento.decision}
          </Badge>
        )}
      </div>

      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">Recebido</dt>
          <dd>
            {formatDateTime(evento.receivedAt)}{' '}
            <span className="text-xs text-muted-foreground">({formatAge(evento.receivedAt)})</span>
          </dd>
        </div>
        {evento.requestedName && (
          <div>
            <dt className="text-xs text-muted-foreground">Nome pedido</dt>
            <dd className="break-words font-medium">{evento.requestedName}</dd>
          </div>
        )}
        {evento.phoneNumber && (
          <div>
            <dt className="text-xs text-muted-foreground">Número</dt>
            <dd className="break-all">{evento.phoneNumber}</dd>
          </div>
        )}
        {evento.wabaId && (
          <div>
            <dt className="text-xs text-muted-foreground">Conta (WABA)</dt>
            <dd className="break-all">{evento.wabaId}</dd>
          </div>
        )}
      </dl>

      {evento.rejectionReason && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
          <p className="break-all font-medium">{evento.rejectionReason}</p>
          {explicacao && <p className="mt-1 text-muted-foreground">{explicacao}</p>}
        </div>
      )}

      <div>
        <Button size="sm" variant="ghost" onClick={() => setAberto((atual) => !atual)}>
          {aberto ? 'Esconder dados brutos' : 'Ver dados brutos'}
        </Button>
        {aberto && (
          <div className="mt-2">
            <JsonBlock label="value" value={evento.value} />
          </div>
        )}
      </div>
    </li>
  );
}

function WhatsappEventsContent() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const naUrl: Filtros = { ...VAZIO };
  for (const campo of CAMPOS) naUrl[campo] = searchParams.get(campo) ?? '';

  const [rascunho, setRascunho] = useState<Filtros>(naUrl);
  const [tipos, setTipos] = useState<string[]>([]);
  const page = Number(searchParams.get('page') ?? 1);

  const { data, loading, error, totalPages } = useOpsList<WhatsappAccountEvent>(
    '/ops/whatsapp-events',
    { ...naUrl, page },
  );

  const carregarTipos = useCallback(async () => {
    try {
      const resposta = await opsApiClient.get<{ fields: string[] }>(
        '/ops/whatsapp-events/vocabulary',
      );
      setTipos(resposta.fields);
    } catch {
      // Só monta o select. Sem ele a lista continua funcionando sem filtro.
      setTipos([]);
    }
  }, []);

  useEffect(() => {
    void carregarTipos();
  }, [carregarTipos]);

  const aplicar = (filtros: Filtros, novaPagina = 1) => {
    const params = new URLSearchParams();
    for (const campo of CAMPOS) {
      if (filtros[campo]) params.set(campo, filtros[campo]);
    }
    if (novaPagina > 1) params.set('page', String(novaPagina));
    router.push(params.toString() ? `/ops/whatsapp?${params.toString()}` : '/ops/whatsapp');
  };

  const definir = (campo: Campo, valor: string) =>
    setRascunho((atual) => ({ ...atual, [campo]: valor }));

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Eventos do WhatsApp</h1>
        <p className="text-sm text-muted-foreground">
          Avisos da Meta sobre a conta do WhatsApp Business: decisão do nome de exibição (com o
          motivo da rejeição, que o painel da Meta não mostra), qualidade do número e mudanças na
          conta.
        </p>
      </div>

      <form
        className="space-y-3 rounded-lg border bg-card p-4"
        onSubmit={(event) => {
          event.preventDefault();
          aplicar(rascunho);
        }}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="field">Tipo</Label>
            <Select
              id="field"
              value={rascunho.field}
              onChange={(event) => definir('field', event.target.value)}
            >
              <option value="">Todos</option>
              {tipos.map((tipo) => (
                <option key={tipo} value={tipo}>
                  {whatsappEventFieldLabels[tipo] ?? tipo}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="from">De</Label>
            <Input
              id="from"
              type="date"
              value={rascunho.from.slice(0, 10)}
              onChange={(event) =>
                definir('from', event.target.value ? `${event.target.value}T00:00:00.000Z` : '')
              }
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="to">Até</Label>
            <Input
              id="to"
              type="date"
              value={rascunho.to.slice(0, 10)}
              onChange={(event) =>
                definir('to', event.target.value ? `${event.target.value}T23:59:59.999Z` : '')
              }
            />
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="submit" size="sm">
            Filtrar
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setRascunho(VAZIO);
              aplicar(VAZIO);
            }}
          >
            Limpar
          </Button>
        </div>
      </form>

      {error && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
        >
          {error}
        </p>
      )}

      {loading && !data && <p className="text-sm text-muted-foreground">Carregando…</p>}

      {data && data.items.length === 0 && (
        <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
          Nenhum evento com esses filtros. Eles chegam pelo webhook da Meta quando o campo
          correspondente está assinado no painel de desenvolvedor.
        </p>
      )}

      {data && data.items.length > 0 && (
        <ul className="space-y-3">
          {data.items.map((evento) => (
            <EventoCard key={evento.id} evento={evento} />
          ))}
        </ul>
      )}

      {data && (
        <Pagination
          page={data.page}
          totalPages={totalPages}
          onPageChange={(nova) => aplicar(naUrl, nova)}
          summary={`${data.total} evento${data.total === 1 ? '' : 's'}`}
          disabled={loading}
        />
      )}
    </div>
  );
}

export default function OpsWhatsappEventsPage() {
  return (
    <Suspense>
      <WhatsappEventsContent />
    </Suspense>
  );
}
