import type { BILLING_POLICY } from '@financial-vellun/shared';

/** Duração do período de teste, em dias (decisão de produto). */
export const TRIAL_DAYS = 30;

/**
 * Janela de tolerância em past_due antes de bloquear o acesso, em dias.
 *
 * O número aparece nos Termos de Serviço, que o leem de `BILLING_POLICY` no
 * pacote compartilhado. A API não importa valores desse pacote (só tipos), então
 * a anotação abaixo é a amarra: se `graceDays` mudar lá e este valor não, o
 * projeto deixa de compilar.
 */
export const GRACE_DAYS: (typeof BILLING_POLICY)['graceDays'] = 3;

/**
 * Prazo de arrependimento, em dias. Mesma amarra do `GRACE_DAYS`: os Termos o
 * leem de `BILLING_POLICY.refundWindowDays`, e a tela de estorno do `/ops` usa
 * este valor para dizer se o pedido está dentro ou fora.
 */
export const REFUND_WINDOW_DAYS: (typeof BILLING_POLICY)['refundWindowDays'] = 7;
