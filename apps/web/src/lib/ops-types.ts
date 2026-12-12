/**
 * Contratos de leitura do painel de operações.
 *
 * As datas chegam como **string ISO**, não `Date`: é o que o JSON transporta, e
 * tipar como `Date` faria o TypeScript concordar com um `toLocaleString` que só
 * quebraria em execução.
 */

import type { FeatureKey } from '@financial-vellun/shared';

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export type OpsFailureStatus = 'pending' | 'reprocessing' | 'reprocessed' | 'discarded';
export type OpsFailureSource = 'whatsapp_inbound' | 'whatsapp_processing' | 'whatsapp_outbound';
export type WebhookEventStatus = 'received' | 'processing' | 'processed' | 'failed' | 'exhausted';
export type OpsAuditResult = 'success' | 'failure' | 'denied';

/** Funcionalidade com feature flag global, como `GET /ops/feature-flags` devolve. */
export interface OpsFeatureFlag {
  key: FeatureKey;
  label: string;
  description: string;
  enabled: boolean;
  /** `true` enquanto ninguém mexeu na flag e vale o default do catálogo. */
  isDefault: boolean;
  updatedAt: string | null;
  updatedBy: { githubLogin: string } | null;
}

/** Plano de assinatura como o painel o vê (`GET /ops/plans`). */
export interface OpsPlan {
  id: string;
  code: string;
  name: string;
  description: string | null;
  /** Duas casas, ponto decimal: `"49.90"`. */
  price: string;
  currency: string;
  interval: 'monthly' | 'annual';
  /** Exibido na tela de assinatura (e aceita checkout novo). */
  isActive: boolean;
  subscriptionCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Número de WhatsApp isento de assinatura (`GET /ops/exemptions`). */
export interface OpsExemption {
  id: string;
  name: string;
  /** Mascarado: `(41) 99999-9999`. */
  phone: string;
  note: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: { githubLogin: string } | null;
}

export interface FailureListItem {
  id: string;
  source: OpsFailureSource;
  sourceQueue: string;
  status: OpsFailureStatus;
  errorType: string;
  errorMessage: string;
  attempts: number;
  permanent: boolean;
  correlationId: string | null;
  phoneHash: string | null;
  firstFailedAt: string | null;
  failedAt: string;
  capturedAt: string;
}

export interface FailureDetail extends FailureListItem {
  providerMessageId: string | null;
  jobId: string | null;
  payload: unknown;
  /** `false` quando o payload veio mascarado. A tela precisa dizer isso. */
  sensitiveRevealed: boolean;
  reprocessedAt: string | null;
  retentionUntil: string;
  /** Explore do Grafana filtrado pela correlação; `null` se não configurado. */
  logsUrl: string | null;
  /** Operação de reprocessamento que tocou esta linha, para achar a trilha. */
  lastOperationId: string | null;
  /**
   * Falhas posteriores da mesma correlação. Zero não prova que o
   * reprocessamento deu certo; maior que zero prova que não deu.
   */
  subsequentFailures: number;
}

/** Desfecho de um item num reprocessamento. */
export type ReprocessItemOutcome =
  | 'republished'
  | 'skipped'
  | 'rejected'
  | 'unresolved'
  | 'not_attempted';

export interface ReprocessItemResult {
  id: string;
  outcome: ReprocessItemOutcome;
  detail?: string;
}

export interface ReprocessBatchResult {
  operationId: string;
  items: ReprocessItemResult[];
  aborted: boolean;
  abortReason?: string;
}

/**
 * Rótulos dos desfechos.
 *
 * `republished` diz **republicada**, não "resolvida": o catálogo não sabe se o
 * pipeline terminou bem. Prometer sucesso aqui seria a mentira mais fácil desta
 * tela.
 */
export const reprocessOutcomeLabels: Record<ReprocessItemOutcome, string> = {
  republished: 'Republicada',
  skipped: 'Pulada',
  rejected: 'Recusada',
  unresolved: 'Sem desfecho',
  not_attempted: 'Não tentada',
};

export interface PaymentEventListItem {
  id: string;
  providerEventId: string;
  eventType: string;
  status: WebhookEventStatus;
  attempts: number;
  receivedAt: string;
  processedAt: string | null;
  lastError: string | null;
  /** Quando o cron vai tentar de novo. `null` em processado e em esgotado. */
  nextRetryAt: string | null;
}

export interface PaymentEventDetail extends PaymentEventListItem {
  attemptedAt: string | null;
  subscriptionId: string | null;
  payload: unknown;
  sensitiveRevealed: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEntry {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  reason: string | null;
  result: OpsAuditResult;
  operationId: string;
  createdAt: string;
  operator: { id: string; githubLogin: string };
}

export interface AuditEntryDetail extends AuditEntry {
  beforeState: unknown;
  afterState: unknown;
}

export interface OpsOverview {
  failures: {
    byStatus: Record<OpsFailureStatus, number>;
    last24h: number;
    oldestPendingAt: string | null;
    topErrorTypes: { errorType: string; count: number }[];
  };
  payments: {
    byStatus: Record<WebhookEventStatus, number>;
    last24hExhausted: number;
    oldestUnresolvedAt: string | null;
  };
  grafana: { dashboards: { key: string; label: string; url: string }[] };
  generatedAt: string;
}

// ── Rótulos ─────────────────────────────────────────────────────────────────
//
// Em português e em um lugar só: os mesmos status aparecem no resumo, na lista e
// no detalhe, e traduzir em cada tela é como as três acabam discordando.

export const failureStatusLabels: Record<OpsFailureStatus, string> = {
  pending: 'Pendente',
  reprocessing: 'Reprocessando',
  reprocessed: 'Reprocessada',
  discarded: 'Descartada',
};

export const failureSourceLabels: Record<OpsFailureSource, string> = {
  whatsapp_inbound: 'Entrada',
  whatsapp_processing: 'Processamento',
  whatsapp_outbound: 'Entrega',
};

/**
 * `failed` e `exhausted` sao estados diferentes, e a tela precisa dizer isso:
 * "Vai retentar" ainda caminha sozinho, "Esgotado" parou e espera alguem. Agir
 * sobre o primeiro seria reprocessar por cima de um retry em andamento.
 */
export const paymentStatusLabels: Record<WebhookEventStatus, string> = {
  received: 'Recebido',
  processing: 'Processando',
  processed: 'Processado',
  failed: 'Vai retentar',
  exhausted: 'Esgotado',
};

/** Desfecho de uma recuperacao de evento de pagamento. */
export type RecoverOutcome =
  | 'processed'
  | 'retry_scheduled'
  | 'exhausted'
  | 'skipped'
  | 'unrecorded';

export interface RecoverResult {
  id: string;
  outcome: RecoverOutcome;
  status: WebhookEventStatus;
  lastError: string | null;
}

export const recoverOutcomeLabels: Record<RecoverOutcome, string> = {
  processed: 'Processado',
  retry_scheduled: 'Falhou de novo, reagendado',
  exhausted: 'Falhou de novo, esgotado',
  skipped: 'Nada a fazer',
  // A tentativa falhou e o banco não aceitou nem o registro da falha. O evento
  // volta sozinho à fila pela varredura de presos.
  unrecorded: 'Falhou sem registro; volta à fila em até 15 min',
};

export const auditResultLabels: Record<OpsAuditResult, string> = {
  success: 'Sucesso',
  failure: 'Falha',
  denied: 'Negada',
};

/**
 * Rótulos das ações da trilha. As chaves espelham `OPS_AUDIT_ACTIONS` na API —
 * são strings estáveis justamente para poderem ser consultadas e traduzidas.
 */
export const auditActionLabels: Record<string, string> = {
  'ops.login.succeeded': 'Login',
  'ops.login.denied': 'Login negado',
  'ops.operator.updated': 'Permissões alteradas',
  'ops.failure.sensitive_viewed': 'Payload em claro visualizado',
  'ops.failure.reprocess_requested': 'Reprocessamento solicitado',
  'ops.failure.reprocess_published': 'Mensagem republicada',
  'ops.failure.discarded': 'Falha descartada',
  'ops.payment_event.recovered': 'Evento de pagamento recuperado',
  'ops.feature_flag.updated': 'Funcionalidade ligada/desligada',
  'ops.plan.created': 'Plano criado',
  'ops.plan.updated': 'Plano alterado',
  'ops.plan.deleted': 'Plano excluído',
  'ops.exemption.created': 'Isenção cadastrada',
  'ops.exemption.updated': 'Isenção alterada',
  'ops.exemption.deleted': 'Isenção excluída',
};

export const auditTargetLabels: Record<string, string> = {
  ops_operator: 'Operador',
  ops_failed_message: 'Falha',
  payment_webhook_event: 'Webhook de pagamento',
  feature_flag: 'Funcionalidade',
  plan: 'Plano',
  subscription_exemption: 'Isenção de assinatura',
};

/** Evento da conta do WhatsApp Business, como `GET /ops/whatsapp-events` devolve. */
export interface WhatsappAccountEvent {
  id: string;
  field: string;
  wabaId: string | null;
  phoneNumber: string | null;
  decision: string | null;
  requestedName: string | null;
  rejectionReason: string | null;
  value: unknown;
  correlationId: string | null;
  receivedAt: string;
}

export const whatsappEventFieldLabels: Record<string, string> = {
  phone_number_name_update: 'Nome de exibição',
  phone_number_quality_update: 'Qualidade do número',
  account_update: 'Conta atualizada',
  account_review_update: 'Revisão da conta',
  account_alerts: 'Alerta da conta',
  business_capability_update: 'Limites da conta',
  message_template_status_update: 'Status de template',
};

export const whatsappDecisionLabels: Record<string, string> = {
  APPROVED: 'Aprovado',
  REJECTED: 'Rejeitado',
  DEFERRED: 'Adiado',
  PENDING: 'Em análise',
};

/**
 * O que cada motivo de rejeição do nome de exibição quer dizer.
 *
 * Os códigos vêm da documentação do webhook `phone_number_name_update`; o
 * painel da Meta não mostra nem o código. Código desconhecido aparece cru.
 */
export const whatsappRejectionReasonLabels: Record<string, string> = {
  NAME_NOT_CONSISTENT:
    'O nome não bate com a marca da empresa (site, documentos, materiais). Mostre o nome exatamente igual no site.',
  NAME_FORMAT_UNACCEPTABLE:
    'Formato não aceito: símbolos, emojis, maiúsculas fora da marca ou formato de site/e-mail.',
  NAME_INDIVIDUAL_ISSUE: 'O nome parece ser de uma pessoa, não de uma empresa.',
  NAME_EMPLOYEE_ISSUE: 'O nome inclui o nome ou identificação de um funcionário.',
  NAME_ENDCLIENT_NOTRELATED: 'O nome é de outra empresa, sem relação comprovada com a sua.',
};

/** Um pagamento na tela de estorno (`GET /ops/billing/payments`). */
export interface OpsBillingPayment {
  id: string;
  providerPaymentId: string | null;
  /** Duas casas, ponto decimal: `"49.90"`. */
  amount: string;
  currency: string;
  status: string;
  paidAt: string | null;
  daysSincePaid: number | null;
  /** `null` sem data de pagamento. Informativo: fora do prazo ainda se pode estornar, com motivo. */
  withinRefundWindow: boolean | null;
  planName: string | null;
  subscriptionStatus: string | null;
  /** `null`: a conta foi excluída; só resta o registro de cobrança, sem dono. */
  userId: string | null;
  /** Mascarados, a não ser para quem tem permissão de dado sensível. Conta excluída: "(conta excluída)". */
  userEmail: string;
  userName: string;
  refundRequested: boolean;
  refundable: boolean;
  refundBlockedReason: string | null;
  /** Estornar cancela a assinatura quando concluir. `null` se não dá para dizer. */
  cancelsSubscription: boolean | null;
}

export interface OpsRefundResult {
  id: string;
  outcome: 'requested';
  withinRefundWindow: boolean | null;
  cancelsSubscription: boolean | null;
  emailSent: boolean;
  /** Conta excluída: não havia a quem avisar, e isso não é falha. */
  accountDeleted: boolean;
}
