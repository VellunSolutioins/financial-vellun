'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { BILLING_POLICY, formatDays } from '@financial-vellun/shared';
import { useCallback, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { ActionDialog } from '@/components/ops/action-dialog';
import { formatDateTime } from '@/components/ops/ops-format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Pagination } from '@/components/ui/pagination';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { useOpsSession } from '@/contexts/ops-session-context';
import { formatBRL } from '@/lib/billing';
import { OpsApiError, opsApiClient } from '@/lib/ops-api-client';
import type { OpsBillingPayment, OpsRefundResult, Paginated } from '@/lib/ops-types';

const PAGE_SIZE = 10;

const schema = z
  .object({
    mode: z.enum(['email', 'paymentId']),
    value: z.string().trim().min(1, 'Informe o que buscar'),
  })
  .superRefine((data, ctx) => {
    if (data.mode === 'email' && !z.string().email().safeParse(data.value).success) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'E-mail inválido' });
    }
  });
type FormData = z.infer<typeof schema>;

interface Busca {
  mode: FormData['mode'];
  value: string;
}

const statusLabels: Record<string, string> = {
  paid: 'Pago',
  refunded: 'Estornado',
  pending: 'Pendente',
  failed: 'Falhou',
  chargeback: 'Contestado',
  canceled: 'Cancelado',
};

/** O pagamento, em palavras: dentro ou fora do prazo de arrependimento. */
function WindowBadge({ payment }: { payment: OpsBillingPayment }) {
  if (payment.withinRefundWindow === null) return <Badge variant="secondary">Sem data</Badge>;
  return payment.withinRefundWindow ? (
    <Badge variant="success">Dentro dos {formatDays(BILLING_POLICY.refundWindowDays)}</Badge>
  ) : (
    <Badge variant="warning">Fora dos {formatDays(BILLING_POLICY.refundWindowDays)}</Badge>
  );
}

function agoLabel(days: number | null): string {
  if (days === null) return 'sem data de pagamento';
  if (days === 0) return 'pago hoje';
  return `pago há ${formatDays(days)}`;
}

/**
 * Reembolso de pagamentos (só `ops_admin`).
 *
 * Mobile first: cada pagamento é um cartão, não uma linha de tabela. O estorno
 * é **total** e só **pede** o reembolso ao Asaas: quem muda o status e cancela a
 * assinatura é o webhook, quando o estorno conclui. A tela diz isso antes de
 * confirmar, porque é a pergunta que o operador faria ao cliente depois.
 */
export default function OpsReembolsosPage() {
  const toast = useToast();
  const { operator } = useOpsSession();
  const canSearchEmail = operator?.canViewSensitive ?? false;

  const [busca, setBusca] = useState<Busca | null>(null);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Paginated<OpsBillingPayment> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [alvo, setAlvo] = useState<OpsBillingPayment | null>(null);

  const {
    register,
    handleSubmit,
    trigger,
    watch,
    formState: { errors },
  } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: { mode: canSearchEmail ? 'email' : 'paymentId', value: '' },
  });
  const mode = canSearchEmail ? watch('mode') : 'paymentId';

  const carregar = useCallback(async (alvoBusca: Busca, pagina: number) => {
    setLoading(true);
    try {
      const query = new URLSearchParams({
        [alvoBusca.mode]: alvoBusca.value,
        page: String(pagina),
        pageSize: String(PAGE_SIZE),
      });
      setData(
        await opsApiClient.get<Paginated<OpsBillingPayment>>(`/ops/billing/payments?${query}`),
      );
      setError(null);
    } catch (err) {
      setData(null);
      setError(err instanceof OpsApiError ? err.message : 'Não foi possível buscar os pagamentos.');
    } finally {
      setLoading(false);
    }
  }, []);

  const buscar = (form: FormData) => {
    const nova = {
      mode: canSearchEmail ? form.mode : ('paymentId' as const),
      value: form.value.trim(),
    };
    setBusca(nova);
    setPage(1);
    void carregar(nova, 1);
  };

  const estornar = async (reason: string) => {
    if (!alvo) return;
    try {
      const result = await opsApiClient.post<OpsRefundResult>(
        `/ops/billing/payments/${alvo.id}/refund`,
        { reason },
      );
      toast.success(
        result.accountDeleted
          ? 'Reembolso pedido ao Asaas. A conta já foi excluída, então não há e-mail a enviar.'
          : result.emailSent
            ? 'Reembolso pedido ao Asaas. O cliente foi avisado por e-mail.'
            : 'Reembolso pedido ao Asaas, mas o e-mail ao cliente não saiu. Avise por contato@.',
      );
      setAlvo(null);
      if (busca) await carregar(busca, page);
    } catch (err) {
      toast.error(err instanceof OpsApiError ? err.message : 'Não foi possível pedir o reembolso.');
      // Um 409 (já pedido) muda o que a tela mostra: recarrega.
      if (busca) await carregar(busca, page);
      setAlvo(null);
    }
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Reembolsos</h1>
        <p className="text-sm text-muted-foreground">
          Reembolso <strong>total</strong> de um pagamento. O pedido vai ao Asaas e leva alguns
          dias; o status muda e a assinatura é cancelada quando o Asaas conclui, não agora.
        </p>
      </div>

      <form
        className="space-y-3 rounded-lg border bg-card p-4"
        onSubmit={handleSubmit(buscar)}
        noValidate
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[12rem_1fr]">
          <div className="space-y-1.5">
            <Label htmlFor="busca-modo">Buscar por</Label>
            <Select id="busca-modo" disabled={!canSearchEmail} {...register('mode')}>
              {canSearchEmail && <option value="email">E-mail do cliente</option>}
              <option value="paymentId">Id do pagamento</option>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="busca-valor">
              {mode === 'email' ? 'E-mail do cliente' : 'Id do pagamento'}
            </Label>
            <Input
              id="busca-valor"
              type={mode === 'email' ? 'email' : 'text'}
              inputMode={mode === 'email' ? 'email' : 'text'}
              autoCapitalize="none"
              placeholder={mode === 'email' ? 'cliente@exemplo.com' : 'pay_… ou id interno'}
              maxLength={254}
              {...register('value', { onBlur: () => void trigger('value') })}
            />
            {errors.value && <p className="text-xs text-destructive">{errors.value.message}</p>}
          </div>
        </div>
        {!canSearchEmail && (
          <p className="text-xs text-muted-foreground">
            Buscar por e-mail exige permissão para ver dados sensíveis.
          </p>
        )}
        <Button type="submit" size="sm" className="w-full sm:w-auto" disabled={loading}>
          {loading ? 'Buscando…' : 'Buscar'}
        </Button>
      </form>

      {error && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
        >
          {error}
        </p>
      )}

      {data && data.items.length === 0 && (
        <p className="rounded-md border bg-card px-3 py-6 text-center text-sm text-muted-foreground">
          Nenhum pagamento encontrado.
        </p>
      )}

      <ul className="space-y-3">
        {data?.items.map((payment) => (
          <li key={payment.id} className="space-y-3 rounded-lg border bg-card p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-lg font-semibold tabular-nums">{formatBRL(payment.amount)}</p>
                <p className="truncate text-sm text-muted-foreground">
                  {payment.userId === null
                    ? payment.userEmail
                    : `${payment.userName} · ${payment.userEmail}`}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Badge variant={payment.status === 'paid' ? 'success' : 'secondary'}>
                  {statusLabels[payment.status] ?? payment.status}
                </Badge>
                {payment.status === 'paid' && <WindowBadge payment={payment} />}
              </div>
            </div>

            <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2">
              <div>
                <dt className="inline">Plano: </dt>
                <dd className="inline text-foreground">{payment.planName ?? '—'}</dd>
              </div>
              <div>
                <dt className="inline">Pagamento: </dt>
                <dd className="inline text-foreground">
                  {payment.paidAt ? formatDateTime(payment.paidAt) : '—'} (
                  {agoLabel(payment.daysSincePaid)})
                </dd>
              </div>
              <div className="min-w-0 sm:col-span-2">
                <dt className="inline">Id no Asaas: </dt>
                <dd className="inline break-all text-foreground">
                  {payment.providerPaymentId ?? '—'}
                </dd>
              </div>
            </dl>

            {payment.refundBlockedReason ? (
              <p className="text-xs text-muted-foreground">{payment.refundBlockedReason}</p>
            ) : (
              <Button
                variant="destructive"
                size="sm"
                className="w-full sm:w-auto"
                onClick={() => setAlvo(payment)}
              >
                Reembolsar
              </Button>
            )}
          </li>
        ))}
      </ul>

      {data && data.total > 0 && busca && (
        <Pagination
          page={data.page}
          totalPages={totalPages}
          onPageChange={(nova) => {
            setPage(nova);
            void carregar(busca, nova);
          }}
          summary={`${data.total} pagamento${data.total === 1 ? '' : 's'}`}
          disabled={loading}
        />
      )}

      <ActionDialog
        open={alvo !== null}
        title="Reembolsar pagamento"
        description={
          alvo && (
            <div className="space-y-3">
              <p>
                Pedir ao Asaas o reembolso <strong>total</strong> de{' '}
                <strong>{formatBRL(alvo.amount)}</strong> de {alvo.userName}.
              </p>
              {alvo.withinRefundWindow === false && (
                <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                  <strong>
                    Fora dos {formatDays(BILLING_POLICY.refundWindowDays)} de arrependimento
                  </strong>{' '}
                  ({agoLabel(alvo.daysSincePaid)}). É permitido, mas explique o motivo na
                  justificativa.
                </p>
              )}
              <p className="text-xs">
                {alvo.cancelsSubscription === true &&
                  'Quando o Asaas concluir, a assinatura é cancelada e o acesso termina. Até lá o cliente continua com acesso. '}
                {alvo.cancelsSubscription === false &&
                  'Este não é o pagamento mais recente da assinatura: estornar não a cancela. '}
                {alvo.cancelsSubscription === null &&
                  'Não foi possível saber se a assinatura será cancelada. '}
                {alvo.userId === null
                  ? 'A conta deste cliente foi excluída: não há e-mail a enviar. '
                  : 'O cliente recebe um e-mail avisando do pedido. '}
                Não dá para desfazer daqui.
              </p>
            </div>
          )
        }
        confirmLabel="Pedir reembolso"
        destructive
        onClose={() => setAlvo(null)}
        onConfirm={estornar}
      />
    </div>
  );
}
