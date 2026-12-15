'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import type { CustomerProfileField } from '@financial-vellun/shared';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/components/ui/toast';
import { useConfirm } from '@/components/ui/confirm';
import { CancelSubscriptionDialog } from '@/components/billing/cancel-subscription-dialog';
import { useAuth } from '@/contexts/auth-context';
import {
  type Plan,
  type SubscriptionState,
  cancelSubscription,
  createCheckout,
  formatBRL,
  formatDate,
  getPlans,
  getSubscription,
  intervalLabel,
  paymentFailureText,
  refundDaysLeftText,
  refundNoticeText,
  refundStatusText,
  statusMeta,
} from '@/lib/billing';

type ReturnStatus = 'success' | 'cancel' | 'required' | null;

const MANAGED_STATUSES = ['active', 'trialing', 'past_due'];

/**
 * Nome de cada dado de cobrança, como aparece no aviso (os mesmos da mensagem
 * da API). O documento sai à parte: CPF ou CNPJ, conforme o tipo de conta.
 */
const BILLING_FIELD_LABELS: Record<Exclude<CustomerProfileField, 'document'>, string> = {
  phone: 'celular',
  postalCode: 'CEP',
  street: 'logradouro',
  addressNumber: 'número',
  neighborhood: 'bairro',
};

export default function AssinaturaPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const { user, refreshSubscriptionAccess } = useAuth();

  const [state, setState] = useState<SubscriptionState | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [returnStatus, setReturnStatus] = useState<ReturnStatus>(null);
  // Abre a lista de planos fora do caminho normal: para quem saiu do checkout
  // sem pagar (sem esperar a tentativa expirar) e para quem vai regularizar um
  // plano que não é mais oferecido.
  const [choosingAgain, setChoosingAgain] = useState(false);
  const [choosingRefund, setChoosingRefund] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [sub, planList] = await Promise.all([getSubscription(), getPlans()]);
      setState(sub);
      setPlans(planList);
      void refreshSubscriptionAccess();
    } catch {
      toast.error('Não foi possível carregar sua assinatura.');
    } finally {
      setLoading(false);
    }
  }, [toast, refreshSubscriptionAccess]);

  useEffect(() => {
    // Lê o retorno do checkout sem useSearchParams (evita Suspense no build).
    const params = new URLSearchParams(window.location.search);
    setReturnStatus((params.get('status') as ReturnStatus) ?? null);
    void load();
  }, [load]);

  const handleSubscribe = async (planId: string) => {
    setBusy(true);
    try {
      const { checkoutUrl } = await createCheckout(planId);
      window.location.assign(checkoutUrl);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não foi possível iniciar o checkout.');
      setBusy(false);
    }
  };

  // Cancela e, quando pedido, solicita o dinheiro de volta.
  const sendCancel = async (refund: boolean) => {
    setBusy(true);
    try {
      const updated = await cancelSubscription({ refund });
      setState(updated);
      void refreshSubscriptionAccess();
      // O estado devolvido manda quando há pedido aberto (feito aqui ou em outro
      // lugar). Sem ele, quem pediu o dinheiro já teve o estorno concluído: a
      // assinatura volta cancelada, sem `refundWindow`.
      const pending = updated.refundWindow?.requested ? updated.refundWindow : null;
      toast.success(
        pending && !pending.confirmed
          ? 'Renovação cancelada. Seu pedido de reembolso está em conferência.'
          : refund
            ? 'Reembolso solicitado. O valor volta no mesmo cartão.'
            : pending
              ? 'Renovação cancelada. Com o reembolso em andamento, o acesso termina quando ele for concluído.'
              : 'Cancelamento agendado para o fim do período.',
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não foi possível cancelar.');
      // A renovação pode ter sido cancelada mesmo com o reembolso falhando.
      await getSubscription().then(setState, () => undefined);
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    const refund = state?.refundWindow;
    // Com direito ao reembolso pela tela, o diálogo tem duas saídas.
    if (refund?.automatic) {
      setChoosingRefund(true);
      return;
    }
    const keepAccess = 'Você continuará com acesso até o fim do período já pago.';
    const ok = await confirm({
      title: 'Cancelar assinatura',
      // Com um estorno pendente, o acesso não vai até o fim do período. Dentro
      // do prazo, mas sem direito pela tela, o reembolso é um pedido à parte.
      description: refund?.requested
        ? 'Há um pedido de reembolso em aberto, e o acesso termina quando o estorno for concluído. Deseja cancelar a renovação mesmo assim?'
        : refund
          ? `${keepAccess} ${refundNoticeText(refund.daysLeft)} Deseja cancelar mesmo assim?`
          : `${keepAccess} Deseja realmente cancelar?`,
      confirmText: 'Cancelar assinatura',
      cancelText: 'Voltar',
      variant: 'destructive',
    });
    if (ok) await sendCancel(false);
  };

  // Para quem já tinha só cancelado e, dentro do prazo, quer o valor de volta.
  const handleRefund = async () => {
    const ok = await confirm({
      title: 'Pedir o dinheiro de volta',
      description:
        'Devolvemos o valor integral no mesmo cartão. O acesso termina quando o estorno for concluído. Vale uma vez por conta, e depois de pedido não dá para desfazer.',
      confirmText: 'Pedir reembolso',
      cancelText: 'Voltar',
      variant: 'destructive',
    });
    if (ok) await sendCancel(true);
  };

  const status = state?.status ?? null;
  const showManagement = !!state?.plan && !!status && MANAGED_STATUSES.includes(status);
  const showPending = status === 'pending' && !choosingAgain;
  // Conta isenta (WhatsApp cadastrado no painel de operações): sem assinatura
  // a gerenciar, não há plano para oferecer.
  const exempt = state?.access.reason === 'exempt';
  // Algo na tela abre um checkout: a lista de planos ou "Regularizar pagamento".
  const offersCheckout =
    (!showManagement && !showPending) || choosingAgain || (showManagement && status === 'past_due');
  // Sem os dados que o provedor de pagamentos exige, o checkout seria recusado.
  const missing = state?.missingBillingFields ?? [];
  const blocked = missing.length > 0;

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Assinatura</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Gerencie seu plano, pagamento e período de cobrança.
        </p>
      </div>

      <ReturnNotice status={returnStatus} />

      {!loading && blocked && offersCheckout && !exempt && (
        <BillingProfileNotice
          missing={missing}
          documentLabel={user?.profileType === 'business' ? 'CNPJ' : 'CPF'}
        />
      )}

      {loading ? (
        <p className="text-muted-foreground">Carregando...</p>
      ) : showManagement ? (
        <ManagementCard
          state={state!}
          busy={busy}
          blocked={blocked}
          onRegularize={() =>
            state!.plan!.isActive ? handleSubscribe(state!.plan!.id) : setChoosingAgain(true)
          }
          onCancel={handleCancel}
          onRefund={handleRefund}
        />
      ) : showPending ? (
        <PendingCard
          busy={busy}
          failure={state?.lastPaymentFailure ?? null}
          onRefresh={load}
          onChooseAgain={() => setChoosingAgain(true)}
        />
      ) : exempt ? (
        <ExemptCard />
      ) : (
        <>
          <StatusNotice status={status} failure={state?.lastPaymentFailure ?? null} />
          <PlansList plans={plans} busy={busy} blocked={blocked} onSubscribe={handleSubscribe} />
        </>
      )}

      {!loading && showManagement && choosingAgain && (
        <>
          <div className="rounded-md border border-input bg-muted/50 px-4 py-3 text-sm text-foreground">
            O seu plano atual não é mais oferecido. Escolha um dos planos abaixo para regularizar.
          </div>
          <PlansList plans={plans} busy={busy} blocked={blocked} onSubscribe={handleSubscribe} />
        </>
      )}

      <CancelSubscriptionDialog
        open={choosingRefund}
        daysLeft={state?.refundWindow?.daysLeft ?? 0}
        onClose={() => setChoosingRefund(false)}
        onChoose={(refund) => {
          setChoosingRefund(false);
          void sendCancel(refund);
        }}
      />
    </div>
  );
}

function ReturnNotice({ status }: { status: ReturnStatus }) {
  if (status === 'success') {
    return (
      <div className="rounded-md border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 px-4 py-3 text-sm text-blue-900 dark:text-blue-300">
        Recebemos seu checkout. A ativação ocorre <strong>após a confirmação do pagamento</strong> e
        pode levar alguns instantes.
      </div>
    );
  }
  if (status === 'cancel') {
    return (
      <div className="rounded-md border border-input bg-muted/50 px-4 py-3 text-sm text-foreground">
        Checkout não concluído. Você pode tentar novamente quando quiser.
      </div>
    );
  }
  if (status === 'required') {
    return (
      <div className="rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-900 dark:text-red-300">
        É necessária uma assinatura ativa para usar o produto.
      </div>
    );
  }
  return null;
}

/**
 * Pede os dados de cobrança antes do checkout, no padrão do aviso de WhatsApp.
 * O cadastro só pede os dados pessoais; CPF e endereço ficam em Minha Conta.
 */
function BillingProfileNotice({
  missing,
  documentLabel,
}: {
  missing: CustomerProfileField[];
  documentLabel: string;
}) {
  const labels = missing.map((field) =>
    field === 'document' ? documentLabel : BILLING_FIELD_LABELS[field],
  );
  const list =
    labels.length > 1 ? `${labels.slice(0, -1).join(', ')} e ${labels.at(-1)}` : labels[0];
  return (
    <div className="rounded-md border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 px-4 py-3 text-sm text-blue-900 dark:text-blue-300">
      Para assinar, complete seus dados de cobrança em Minha Conta: {list}.{' '}
      <Link href="/app/conta" className="font-semibold underline">
        Completar dados
      </Link>
    </div>
  );
}

function ExemptCard() {
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">Acesso liberado</CardTitle>
          <Badge variant="success">Isento</Badge>
        </div>
      </CardHeader>
      <CardContent>
        <p className="text-sm text-muted-foreground">
          Sua conta está isenta de assinatura: você usa o app e o WhatsApp sem cobrança.
        </p>
      </CardContent>
    </Card>
  );
}

/** Por que a tela voltou a oferecer os planos, quando isso não é óbvio. */
function StatusNotice({
  status,
  failure,
}: {
  status: SubscriptionState['status'];
  failure: SubscriptionState['lastPaymentFailure'];
}) {
  if (status === 'expired') {
    return (
      <div className="rounded-md border border-input bg-muted/50 px-4 py-3 text-sm text-foreground">
        A última tentativa de assinatura não foi concluída e nada foi cobrado. Escolha um plano para
        tentar de novo.
      </div>
    );
  }
  if (status === 'unpaid') {
    return (
      <div className="rounded-md border border-yellow-300 dark:border-yellow-800 bg-yellow-50 dark:bg-yellow-950/40 px-4 py-3 text-sm text-yellow-900 dark:text-yellow-300">
        {failure
          ? `${paymentFailureText(failure.reason)} Escolha um plano para tentar de novo, se possível com outro cartão.`
          : 'Não conseguimos confirmar o seu pagamento. Escolha um plano para regularizar e voltar a usar o produto.'}
      </div>
    );
  }
  return null;
}

function ManagementCard({
  state,
  busy,
  blocked,
  onRegularize,
  onCancel,
  onRefund,
}: {
  state: SubscriptionState;
  busy: boolean;
  /** Faltam dados de cobrança: regularizar abriria um checkout recusado. */
  blocked: boolean;
  onRegularize: () => void;
  onCancel: () => void;
  onRefund: () => void;
}) {
  const refund = state.refundWindow;
  const meta = statusMeta(state.status);
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base">{state.plan?.name ?? 'Plano'}</CardTitle>
          <Badge variant={meta.variant}>{meta.label}</Badge>
        </div>
        {state.plan && (
          <p className="text-xs text-muted-foreground">
            {formatBRL(state.plan.price)} · {intervalLabel(state.plan.interval)}
          </p>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {state.status === 'past_due' && (
          <div className="rounded-md border border-yellow-300 dark:border-yellow-800 bg-yellow-50 dark:bg-yellow-950/40 px-3 py-2 text-sm text-yellow-900 dark:text-yellow-300">
            Seu último pagamento não foi confirmado. Regularize para manter o acesso
            {state.graceUntil ? ` (garantido até ${formatDate(state.graceUntil)})` : ''}. Você
            informa o cartão de novo e a cobrança anterior é cancelada.
          </div>
        )}
        {state.lastPaymentFailure &&
          (state.status === 'past_due' ? (
            <p className="text-sm text-muted-foreground">
              {paymentFailureText(state.lastPaymentFailure.reason)}
            </p>
          ) : (
            <div className="rounded-md border border-yellow-300 dark:border-yellow-800 bg-yellow-50 dark:bg-yellow-950/40 px-3 py-2 text-sm text-yellow-900 dark:text-yellow-300">
              {paymentFailureText(state.lastPaymentFailure.reason)} Confira o cartão com o banco
              antes do próximo vencimento.
            </div>
          ))}
        {refund?.requested ? (
          <div className="rounded-md border border-input bg-muted/50 px-3 py-2 text-sm text-foreground">
            {refundStatusText(refund)}
          </div>
        ) : (
          state.cancelAtPeriodEnd && (
            <div className="space-y-2 rounded-md border border-input bg-muted/50 px-3 py-2 text-sm text-foreground">
              <p>
                Cancelamento programado. Seu acesso continua até{' '}
                {formatDate(state.currentPeriodEnd)}.
              </p>
              {refund?.automatic ? (
                <>
                  <p className="text-muted-foreground">
                    Você ainda pode receber o valor de volta ({refundDaysLeftText(refund.daysLeft)}
                    ).
                  </p>
                  <Button
                    variant="outline"
                    className="w-full sm:w-auto"
                    onClick={onRefund}
                    disabled={busy}
                  >
                    Pedir o dinheiro de volta
                  </Button>
                </>
              ) : (
                refund && (
                  <p className="text-muted-foreground">{refundNoticeText(refund.daysLeft)}</p>
                )
              )}
            </div>
          )
        )}

        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-sm">
          {state.status === 'trialing' && (
            <Field label="Teste até" value={formatDate(state.trialEndsAt)} />
          )}
          {/* Cancelada a renovação (ou com o reembolso pedido), não há próxima cobrança. */}
          {!state.cancelAtPeriodEnd && !refund?.requested && (
            <Field label="Próxima cobrança" value={formatDate(state.currentPeriodEnd)} />
          )}
        </dl>

        <div className="flex flex-col gap-2 sm:flex-row">
          {state.status === 'past_due' && (
            <Button onClick={onRegularize} disabled={busy || blocked}>
              Regularizar pagamento
            </Button>
          )}
          {!state.cancelAtPeriodEnd && (
            <Button variant="destructive" onClick={onCancel} disabled={busy}>
              Cancelar assinatura
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function PendingCard({
  busy,
  failure,
  onRefresh,
  onChooseAgain,
}: {
  busy: boolean;
  failure: SubscriptionState['lastPaymentFailure'];
  onRefresh: () => void;
  onChooseAgain: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {failure ? 'Pagamento não aprovado' : 'Pagamento em processamento'}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {failure
            ? `${paymentFailureText(failure.reason)} Você pode escolher o plano de novo e tentar com outro cartão.`
            : 'Estamos aguardando a confirmação do pagamento. Assim que for aprovado, sua assinatura é ativada automaticamente.'}
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button variant="outline" onClick={onRefresh} disabled={busy}>
            Atualizar status
          </Button>
          <Button variant={failure ? 'default' : 'ghost'} onClick={onChooseAgain} disabled={busy}>
            {failure ? 'Escolher plano de novo' : 'Não paguei, escolher plano'}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function PlansList({
  plans,
  busy,
  blocked,
  onSubscribe,
}: {
  plans: Plan[];
  busy: boolean;
  /** Faltam dados de cobrança: só o plano gratuito (sem PSP) continua livre. */
  blocked: boolean;
  onSubscribe: (planId: string) => void;
}) {
  if (plans.length === 0) {
    return <p className="text-muted-foreground">Nenhum plano disponível no momento.</p>;
  }
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {plans.map((plan) => (
        <Card key={plan.id} className="flex flex-col">
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-base">{plan.name}</CardTitle>
              <Badge variant="secondary">{intervalLabel(plan.interval)}</Badge>
            </div>
            {plan.description && (
              <p className="text-xs text-muted-foreground">{plan.description}</p>
            )}
          </CardHeader>
          <CardContent className="flex flex-1 flex-col justify-between gap-4">
            <p className="text-2xl font-bold">
              {formatBRL(plan.price)}
              <span className="text-sm font-normal text-muted-foreground">
                {' '}
                /{plan.interval === 'annual' ? 'ano' : 'mês'}
              </span>
            </p>
            <Button
              onClick={() => onSubscribe(plan.id)}
              disabled={busy || (blocked && Number(plan.price) > 0)}
            >
              Assinar
            </Button>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}
