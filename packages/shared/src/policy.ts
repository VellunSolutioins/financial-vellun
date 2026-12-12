/**
 * Prazos e contato que aparecem nos Termos de Serviço e na Política de
 * Privacidade, e que o sistema também cumpre.
 *
 * **Os textos legais não digitam esses números: interpolam daqui.** Assim,
 * mudar um prazo muda o texto junto.
 *
 * A API consome este pacote só com `import type` (um valor em runtime não
 * chegaria ao `dist/` dela), então ela mantém uma cópia do número que ela usa e
 * a amarra a este por tipo. Ver `billing.constants.ts`: se o valor daqui mudar e
 * o de lá não, a API deixa de compilar.
 */
export const BILLING_POLICY = {
  /** Dias de tolerância depois de uma cobrança recusada, antes de bloquear o acesso. */
  graceDays: 3,
  /** Direito de arrependimento: dias para desistir com reembolso integral (CDC, art. 49). */
  refundWindowDays: 7,
  /** Antecedência mínima do aviso de mudança de preço para quem já assina. */
  priceChangeNoticeDays: 30,
  /** Prazo para responder a um pedido de titular de dados (LGPD). */
  privacyResponseDays: 15,
  /**
   * Anos de guarda do registro de cobrança anônimo (conta excluída), contados do último
   * evento de cobrança, não da exclusão. **Provisório**: assumido em 12/12/2026, a confirmar com contador/advogado
   * (docs/plans/022). A Privacidade só passa a citar o número quando o job que apaga
   * estiver no ar e o prazo confirmado.
   */
  billingRetentionYears: 5,
} as const;

/** Atendimento, pedidos de titular (LGPD) e contato do encarregado de dados. */
export const CONTACT_EMAIL = 'contato@zeloo.app.br';

/** "1 dia", "3 dias": para o número nunca sair concordando errado no texto. */
export function formatDays(days: number): string {
  return days === 1 ? '1 dia' : `${days} dias`;
}
