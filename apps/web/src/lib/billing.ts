import {
  BILLING_POLICY,
  CONTACT_EMAIL,
  formatDays,
  type CustomerProfileField,
  type PaymentFailureReason,
} from '@financial-vellun/shared';

import { apiClient } from './api-client';

export type BillingInterval = 'monthly' | 'annual';

export type SubscriptionStatus =
  | 'pending'
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'canceled'
  | 'unpaid'
  | 'expired';

export interface Plan {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  price: string; // Decimal serializado como string pela API
  currency: string;
  interval: BillingInterval;
  isActive: boolean;
  features?: Record<string, unknown> | null;
}

export interface SubscriptionAccess {
  allowed: boolean;
  reason: string;
  status: SubscriptionStatus | null;
  subscriptionId: string | null;
}

/** Explicação da recusa, para quem não conhece os termos da operadora. */
export function paymentFailureText(reason: PaymentFailureReason | null): string {
  if (reason === 'risk_rejected') {
    return 'O pagamento não foi aprovado na análise de segurança da operadora do cartão.';
  }
  return 'O cartão foi recusado na última tentativa de cobrança.';
}

export interface SubscriptionState {
  status: SubscriptionStatus | null;
  plan: Plan | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  trialEndsAt: string | null;
  graceUntil: string | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: string | null;
  /** Última cobrança recusada; some quando um pagamento é aprovado. */
  lastPaymentFailure: { at: string; reason: PaymentFailureReason | null } | null;
  /**
   * Dados do cadastro que faltam para assinar (exigidos pelo provedor de
   * pagamentos). Enquanto houver algum, a tela não abre checkout.
   */
  missingBillingFields: CustomerProfileField[];
  /** Presente enquanto há reembolso a que a assinatura dá direito (ou já pedido). */
  refundWindow: RefundWindow | null;
  access: SubscriptionAccess;
}

export interface RefundWindow {
  /** Dias que restam do prazo de arrependimento; 0 = hoje é o último. */
  daysLeft: number;
  /** Pode pedir pela própria tela; `false` = só por e-mail. */
  automatic: boolean;
  /** Já pedido, aguardando o estorno ser concluído. */
  requested: boolean;
  /** O processador de pagamentos aceitou o pedido; `false` = em conferência. */
  confirmed: boolean;
}

/** Situação de um reembolso já pedido, como o cliente a lê. */
export function refundStatusText(refund: RefundWindow): string {
  return refund.confirmed
    ? 'Reembolso solicitado. O valor volta no mesmo cartão, no prazo da operadora, e o acesso termina quando o estorno for concluído.'
    : `Seu pedido de reembolso está em conferência com o processador de pagamentos. Não precisa pedir de novo; se o valor não aparecer na fatura, escreva para ${CONTACT_EMAIL}.`;
}

export function refundDaysLeftText(daysLeft: number): string {
  if (daysLeft <= 0) return 'hoje é o último dia';
  return daysLeft === 1 ? 'resta 1 dia' : `restam ${formatDays(daysLeft)}`;
}

/**
 * Aviso de que, dentro do prazo de arrependimento, o reembolso se pede à parte:
 * cancelar só interrompe as próximas cobranças e não devolve o valor.
 */
export function refundNoticeText(daysLeft: number): string {
  return (
    `Você está dentro do prazo de arrependimento de ${formatDays(BILLING_POLICY.refundWindowDays)} (${refundDaysLeftText(daysLeft)}). ` +
    `Cancelar não devolve o valor: para receber de volta o valor integral, peça o reembolso em ${CONTACT_EMAIL}. ` +
    'O acesso termina quando o estorno é concluído.'
  );
}

export const getPlans = () => apiClient.get<Plan[]>('/billing/plans');

export const getSubscription = () => apiClient.get<SubscriptionState>('/billing/subscription');

export const createCheckout = (planId: string) =>
  apiClient.post<{ checkoutUrl: string }>('/billing/checkout', { planId });

/** `refund` pede também o valor de volta (só quando `refundWindow.automatic`). */
export const cancelSubscription = ({ refund = false }: { refund?: boolean } = {}) =>
  apiClient.post<SubscriptionState>('/billing/cancel', { refund });

/** Formata valor monetário em R$ (pt-BR). */
export function formatBRL(value: string | number): string {
  return Number(value).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function intervalLabel(interval: BillingInterval): string {
  return interval === 'annual' ? 'Anual' : 'Mensal';
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('pt-BR');
}

const STATUS_META: Record<
  SubscriptionStatus,
  { label: string; variant: 'success' | 'warning' | 'destructive' | 'secondary' }
> = {
  active: { label: 'Ativa', variant: 'success' },
  trialing: { label: 'Em teste', variant: 'success' },
  past_due: { label: 'Pagamento pendente', variant: 'warning' },
  pending: { label: 'Aguardando pagamento', variant: 'secondary' },
  unpaid: { label: 'Não paga', variant: 'destructive' },
  canceled: { label: 'Cancelada', variant: 'secondary' },
  expired: { label: 'Expirada', variant: 'destructive' },
};

export function statusMeta(status: SubscriptionStatus | null) {
  if (!status) return { label: 'Sem assinatura', variant: 'secondary' as const };
  return STATUS_META[status];
}
