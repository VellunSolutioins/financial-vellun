import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';

/**
 * Colunas que nunca saem na exportação, qualquer que seja o modelo: hashes,
 * tokens e segredos não são "dado do titular", são o que protege a conta dele.
 * Vale também para colunas futuras: o que casar com isto é descartado.
 */
const SECRET_COLUMN = /hash|token|secret|password/i;

export interface ExportSet {
  /** Nome da lista no arquivo exportado. */
  key: string;
  model: Prisma.ModelName;
  /** Filtro que limita ao próprio titular. */
  where: (userId: string) => Record<string, unknown>;
}

const OWN = (userId: string) => ({ userId });

/**
 * O que a exportação leva. O teste de cobertura exige que todo modelo classificado em
 * `account-data-classification` esteja aqui ou em {@link EXPORT_EXCLUDED}: tabela nova
 * ligada ao usuário obriga a decidir.
 */
export const EXPORT_SETS: ExportSet[] = [
  { key: 'individualProfile', model: 'IndividualProfile', where: OWN },
  { key: 'businessProfile', model: 'BusinessProfile', where: OWN },
  { key: 'accounts', model: 'Account', where: OWN },
  { key: 'creditCards', model: 'CreditCard', where: (userId) => ({ account: { userId } }) },
  { key: 'creditCardInvoices', model: 'CreditCardInvoice', where: OWN },
  { key: 'cardPayments', model: 'CardPayment', where: OWN },
  { key: 'installmentPurchases', model: 'InstallmentPurchase', where: OWN },
  { key: 'categories', model: 'Category', where: OWN },
  { key: 'contacts', model: 'Contact', where: OWN },
  { key: 'transactions', model: 'Transaction', where: OWN },
  { key: 'transactionSettlements', model: 'TransactionSettlement', where: OWN },
  { key: 'accountTransfers', model: 'AccountTransfer', where: OWN },
  { key: 'reminders', model: 'Reminder', where: OWN },
  { key: 'agendaEvents', model: 'AgendaEvent', where: OWN },
  { key: 'notes', model: 'Note', where: OWN },
  { key: 'spendingGoals', model: 'SpendingGoal', where: OWN },
  { key: 'whatsappContacts', model: 'WhatsappContact', where: OWN },
  { key: 'aiConversations', model: 'AiConversation', where: OWN },
  {
    key: 'aiMessages',
    model: 'AiMessage',
    where: (userId) => ({ conversation: { userId } }),
  },
  { key: 'aiExtractedTransactions', model: 'AiExtractedTransaction', where: OWN },
  { key: 'subscriptions', model: 'Subscription', where: OWN },
  { key: 'payments', model: 'Payment', where: OWN },
];

/** Tabelas com vínculo ao usuário que ficam de fora da exportação, e por quê. */
export const EXPORT_EXCLUDED: Record<string, string> = {
  UserSession:
    'segurança: guarda hash de token, IP e navegador; o titular vê os aparelhos em Minha Conta',
  UserSecurityEvent: 'trilha de segurança (IP e navegador); não é conteúdo do titular',
  PasswordResetToken: 'só o hash de links temporários',
  EmailChangeRevertToken: 'só o hash de links temporários',
  PhoneVerification: 'códigos de verificação temporários',
  OpsFailedMessage: 'fila técnica de falhas do pipeline; apagada por retenção própria',
  PaymentWebhookEvent: 'payload técnico do Asaas; os pagamentos já saem em `payments`',
  SubscriptionAudit: 'trilha técnica da assinatura; os dados dela já saem em `subscriptions`',
};

/** Colunas escalares de um modelo, sem as que guardam segredo. */
export function exportableColumns(model: Prisma.ModelName): string[] {
  const entry = Prisma.dmmf.datamodel.models.find((m) => m.name === model);
  if (!entry) throw new Error(`Modelo desconhecido: ${model}`);
  return entry.fields
    .filter((field) => field.kind !== 'object' && !SECRET_COLUMN.test(field.name))
    .map((field) => field.name);
}

function selectOf(model: Prisma.ModelName): Record<string, true> {
  return Object.fromEntries(exportableColumns(model).map((column) => [column, true as const]));
}

function delegateName(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

export interface AccountExport {
  schemaVersion: 1;
  exportedAt: string;
  user: Record<string, unknown>;
  data: Record<string, unknown[]>;
}

/**
 * Exportação dos dados do titular (LGPD, portabilidade). Só do próprio `userId`, e só
 * colunas permitidas: sem `passwordHash`, hashes de token nem payload técnico do PSP.
 */
@Injectable()
export class AccountExportService {
  constructor(private readonly prisma: PrismaService) {}

  async export(userId: string, now: Date = new Date()): Promise<AccountExport> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: selectOf('User'),
    });
    if (!user) throw new NotFoundException('Conta não encontrada.');

    const data: Record<string, unknown[]> = {};
    for (const set of EXPORT_SETS) {
      const delegate = (
        this.prisma as unknown as Record<
          string,
          { findMany(args: Record<string, unknown>): Promise<unknown[]> }
        >
      )[delegateName(set.model)];
      data[set.key] = await delegate.findMany({
        where: set.where(userId),
        select: selectOf(set.model),
      });
    }
    return { schemaVersion: 1, exportedAt: now.toISOString(), user, data };
  }
}
