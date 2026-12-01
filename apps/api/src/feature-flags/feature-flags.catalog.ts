import type { FeatureKey } from '@financial-vellun/shared';

export interface FeatureDefinition {
  /** Nome como aparece no menu do app. */
  label: string;
  /** O que o operador desliga ao desmarcar a flag. */
  description: string;
  /** Estado enquanto ninguém mexeu na flag (sem linha em `feature_flags`). */
  defaultEnabled: boolean;
}

/**
 * Funcionalidades do app (e ações do agente de WhatsApp) que podem ser
 * desligadas pelo /ops.
 *
 * Os itens essenciais do menu (Dashboard, Lançamentos, Recorrências,
 * Parcelamentos, Faturas, Metas, Cartões, Contas, Categorias) **não** entram
 * aqui: ficam sempre disponíveis. O `satisfies` obriga o catálogo a ter uma
 * entrada para cada `FeatureKey` — uma flag nova no tipo compartilhado não
 * compila sem rótulo e default.
 */
export const FEATURE_CATALOG = {
  agenda: {
    label: 'Agenda e Lembretes',
    description: 'Eventos da agenda e lembretes de contas a pagar.',
    defaultEnabled: true,
  },
  notes: {
    label: 'Anotações',
    description: 'Bloco de anotações livres do usuário.',
    defaultEnabled: true,
  },
  // Ações do agente no WhatsApp (docs/plans/018): nascem desligadas e são
  // ligadas no /ops depois de validadas. Não têm tela no app.
  whatsapp_summary: {
    label: 'Resumo pelo WhatsApp',
    description: 'O agente responde resumo, saldo e "quanto gastei?" pelo WhatsApp.',
    defaultEnabled: false,
  },
  whatsapp_payments: {
    label: 'Baixa e fatura pelo WhatsApp',
    description:
      'O agente marca contas em aberto como pagas ou recebidas e registra o pagamento da fatura.',
    defaultEnabled: false,
  },
  whatsapp_edit: {
    label: 'Corrigir e excluir pelo WhatsApp',
    description:
      'O agente corrige ou exclui lançamentos dos últimos 30 dias, sempre com confirmação.',
    defaultEnabled: false,
  },
  // docs/plans/021: só ligar com a OpenAI e o token da Meta configurados no
  // worker e a leitura validada na coleção de avaliação.
  whatsapp_receipts: {
    label: 'Comprovante por foto no WhatsApp',
    description:
      'O agente lê foto de comprovante e propõe o lançamento, sempre com confirmação. Desligada, a foto recebe um pedido para digitar o lançamento.',
    defaultEnabled: false,
  },
} as const satisfies Record<FeatureKey, FeatureDefinition>;

export const FEATURE_KEYS = Object.keys(FEATURE_CATALOG) as FeatureKey[];

/**
 * Flags que as páginas públicas podem ler sem sessão (`GET /features/public`).
 * Só entra aqui o que a home realmente usa: o resto do catálogo inclui recursos
 * ainda não lançados, que não devem ficar visíveis para quem não está logado.
 */
export const PUBLIC_FEATURE_KEYS = ['whatsapp_edit'] as const satisfies readonly FeatureKey[];

export type PublicFeatureKey = (typeof PUBLIC_FEATURE_KEYS)[number];

export function isFeatureKey(value: string): value is FeatureKey {
  return Object.prototype.hasOwnProperty.call(FEATURE_CATALOG, value);
}
