/**
 * Para cada tabela que guarda dado de um usuário, o que acontece com ela quando
 * a conta é excluída. O teste de completude (`account-data-classification.spec`)
 * lê o schema do Prisma e **falha se uma tabela nova com vínculo ao usuário não
 * estiver aqui**: é o que impede o furo silencioso de uma tabela que ninguém
 * lembrou de tratar (o plano 008 nasceu desatualizado por isso).
 *
 * - `cascade`: sai junto com o `User` (`onDelete: Cascade`).
 * - `explicit`: apagada por código, porque o banco não a leva sozinho.
 * - `retained`: fica, **sem identificar ninguém** (`user_id` nulo e dados pessoais
 *   tirados), pelo prazo de `BILLING_RETENTION_YEARS`.
 * - `via_parent`: sem vínculo próprio com o usuário; sai com a tabela de que depende.
 * - `separate_retention`: não é apagada na exclusão; tem prazo próprio.
 */
export type Treatment = 'cascade' | 'explicit' | 'retained' | 'via_parent' | 'separate_retention';

export interface Classification {
  treatment: Treatment;
  why: string;
}

export const USER_DATA_CLASSIFICATION: Record<string, Classification> = {
  // Acesso e segurança
  UserSession: { treatment: 'cascade', why: 'sessões; apagar derruba o acesso na hora' },
  UserSecurityEvent: {
    treatment: 'cascade',
    why: 'o trigger append-only recusa UPDATE e TRUNCATE, não a cascata (provado em teste)',
  },
  PasswordResetToken: { treatment: 'cascade', why: 'tokens de redefinição' },
  EmailChangeRevertToken: { treatment: 'cascade', why: 'guarda o e-mail anterior' },
  PhoneVerification: { treatment: 'cascade', why: 'códigos de verificação do telefone' },
  IndividualProfile: { treatment: 'cascade', why: 'CPF' },
  BusinessProfile: { treatment: 'cascade', why: 'CNPJ e razão social' },

  // Produto
  Account: { treatment: 'cascade', why: 'contas' },
  Category: { treatment: 'cascade', why: 'categorias do usuário' },
  Transaction: { treatment: 'cascade', why: 'lançamentos' },
  Contact: { treatment: 'cascade', why: 'clientes e fornecedores' },
  CreditCard: { treatment: 'via_parent', why: 'cartões pertencem a uma conta (Account)' },
  CreditCardInvoice: { treatment: 'cascade', why: 'faturas' },
  CardPayment: { treatment: 'cascade', why: 'pagamentos de fatura' },
  InstallmentPurchase: { treatment: 'cascade', why: 'compras parceladas' },
  TransactionSettlement: { treatment: 'cascade', why: 'liquidações' },
  AccountTransfer: { treatment: 'cascade', why: 'transferências' },
  Reminder: { treatment: 'cascade', why: 'lembretes' },
  AgendaEvent: { treatment: 'cascade', why: 'agenda' },
  Note: { treatment: 'cascade', why: 'notas' },
  SpendingGoal: { treatment: 'cascade', why: 'metas' },

  // WhatsApp e IA: as relações com o usuário são SetNull, não Cascade
  WhatsappContact: {
    treatment: 'explicit',
    why: 'SetNull: sem apagar, o telefone (único) sobraria e travaria um novo cadastro',
  },
  AiConversation: {
    treatment: 'explicit',
    why: 'SetNull; apagada por userId, não só pela cascata do contato, que pode ter mudado de dono',
  },
  AiMessage: { treatment: 'via_parent', why: 'sai com a conversa (Cascade)' },
  AiExtractedTransaction: { treatment: 'cascade', why: 'extrações da IA' },
  OpsFailedMessage: {
    treatment: 'explicit',
    why: 'o telefone e o texto da mensagem ficam em claro no payload; apagada pelo hash do telefone',
  },

  // Cobrança: retida sem identificar ninguém
  Subscription: { treatment: 'retained', why: 'registro de cobrança; user_id vira nulo (SetNull)' },
  Payment: { treatment: 'retained', why: 'registro de cobrança; user_id vira nulo (SetNull)' },
  PaymentWebhookEvent: {
    treatment: 'retained',
    why: 'payload sem dado pessoal; apagado junto da assinatura pela retenção',
  },
  SubscriptionAudit: {
    treatment: 'retained',
    why: 'metadados sem dado pessoal; saem com a assinatura (Cascade)',
  },
};

/** Tabelas com vínculo ao usuário que NÃO entram na exclusão, e por quê. */
export const NOT_USER_DATA: Record<string, string> = {
  SubscriptionExemption:
    'telefone de sócio/equipe isento, cadastrado por um operador; não é dado de cliente',
  OpsWhatsappAccountEvent: 'eventos da conta do WhatsApp Business da empresa, não de clientes',
  OpsAuditLog: 'trilha append-only de operadores; guarda o id do alvo e justificativas de operador',
};
