import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PaymentStatus, Prisma, SubscriptionStatus } from '@prisma/client';

import { PaymentProviderError } from '../billing/providers/payment-provider.errors';
import { REFUND_WINDOW_DAYS } from '../billing/billing.constants';
import { refundWindowOf } from '../billing/refund-window';
import { PAYMENT_PROVIDER, PaymentProvider } from '../billing/providers/payment-provider.interface';
import { SubscriptionAuditService } from '../billing/services/subscription-audit.service';
import { lockSubscription } from '../common/db';
import { normalizePhone, phoneVariants } from '../common/phone.util';
import { MailService } from '../mail/mail.service';
import { hashPhone } from '../ops/failures/ops-failed-messages.service';
import { PrismaService } from '../prisma/prisma.service';
import { redactPersonalData, redactText } from './personal-data-redaction';

/** Assinaturas que ainda cobram (ou podem cobrar) e precisam ser canceladas. */
const LIVE_STATUSES: SubscriptionStatus[] = [
  SubscriptionStatus.pending,
  SubscriptionStatus.trialing,
  SubscriptionStatus.active,
  SubscriptionStatus.past_due,
  SubscriptionStatus.unpaid,
];

/**
 * A transação apaga uma conta inteira em cascata; o prazo padrão do Prisma (5 s)
 * é curto para quem tem anos de lançamentos.
 */
const DELETION_TX_OPTIONS = { maxWait: 10_000, timeout: 120_000 } as const;

export interface DeletionPreview {
  /** O que sai com a conta. */
  willDelete: {
    accounts: number;
    creditCards: number;
    transactions: number;
    categories: number;
    contacts: number;
    notes: number;
    sessions: number;
  };
  whatsapp: { contacts: number; conversations: number; messages: number; failedMessages: number };
  /** O que fica, sem identificar ninguém. */
  retained: { subscriptions: number; payments: number; webhookEvents: number };
  provider: { liveSubscriptions: number; customers: number };
}

export interface DeletionResult {
  userId: string;
  requestedBy: string;
  subscriptionsCanceled: number;
  paymentsRetained: number;
  webhookEventsScrubbed: number;
  whatsappContactsDeleted: number;
  conversationsDeleted: number;
  failedMessagesDeleted: number;
  providerCustomersDeleted: number;
  providerCustomersFailed: number;
  /** Clientes do Asaas mantidos de propósito: há pagamento dentro do prazo de reembolso. */
  providerCustomersKept: number;
  emailSent: boolean;
}

function digits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}

/** `%`, `_` e `\` têm sentido num `LIKE`; um id do PSP tem `_`. */
function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, '\\$&')}%`;
}

/**
 * Exclusão de conta (LGPD). **Uma implementação só**: a tela de Minha Conta, o
 * script de último recurso e o painel chamam este serviço, para o resultado
 * nunca depender de por onde o pedido entrou.
 *
 * Ordem do `execute`, e por quê:
 *
 * 1. **Asaas primeiro, fora da transação.** Cancelar lá é idempotente e não se
 *    desfaz num rollback daqui; se falhar, aborta antes de tocar em qualquer
 *    dado. O contrário deixaria cobrando uma conta que já não existe.
 * 2. **Uma transação** que apaga o que o banco não leva sozinho (WhatsApp e IA
 *    têm `SetNull`), tira o dado pessoal da cobrança que a lei manda reter e
 *    apaga o `User`. A cascata leva o resto; a cobrança fica com `user_id` nulo.
 * 3. **Depois, melhor esforço:** apagar o cliente no Asaas e avisar por e-mail.
 *    O que falha aqui é registrado, não desfaz a exclusão.
 *
 * O estado do agente em Redis é do PR seguinte (plano 022, fase 3.4).
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptionAudit: SubscriptionAuditService,
    private readonly mail: MailService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  /** Só leitura: o que `execute` faria. Sem dado pessoal na resposta. */
  async preview(userId: string): Promise<DeletionPreview> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        phone: true,
        whatsappContacts: { select: { id: true, phoneNumber: true } },
        subscriptions: {
          select: { id: true, status: true, provider: true, providerCustomerId: true },
        },
      },
    });
    if (!user) throw new NotFoundException('Conta não encontrada.');

    const contactIds = user.whatsappContacts.map((contact) => contact.id);
    const subscriptionIds = user.subscriptions.map((sub) => sub.id);
    const hashes = this.phoneHashes(user.phone, user.whatsappContacts);
    const owned = { userId };

    const [
      accounts,
      creditCards,
      transactions,
      categories,
      contacts,
      notes,
      sessions,
      conversations,
      messages,
      failedMessages,
      payments,
      webhookEvents,
    ] = await Promise.all([
      this.prisma.account.count({ where: owned }),
      this.prisma.creditCard.count({ where: { account: owned } }),
      this.prisma.transaction.count({ where: owned }),
      this.prisma.category.count({ where: owned }),
      this.prisma.contact.count({ where: owned }),
      this.prisma.note.count({ where: owned }),
      this.prisma.userSession.count({ where: owned }),
      this.prisma.aiConversation.count({
        where: { OR: [{ userId }, { whatsappContactId: { in: contactIds } }] },
      }),
      this.prisma.aiMessage.count({
        where: {
          conversation: { OR: [{ userId }, { whatsappContactId: { in: contactIds } }] },
        },
      }),
      hashes.length > 0
        ? this.prisma.opsFailedMessage.count({ where: { phoneHash: { in: hashes } } })
        : 0,
      this.prisma.payment.count({ where: owned }),
      this.prisma.paymentWebhookEvent.count({ where: { subscriptionId: { in: subscriptionIds } } }),
    ]);

    const live = user.subscriptions.filter(
      (sub) => sub.provider === this.provider.name && LIVE_STATUSES.includes(sub.status),
    );
    const customers = new Set(
      user.subscriptions
        .filter((sub) => sub.provider === this.provider.name && sub.providerCustomerId)
        .map((sub) => sub.providerCustomerId),
    );

    return {
      willDelete: { accounts, creditCards, transactions, categories, contacts, notes, sessions },
      whatsapp: {
        contacts: contactIds.length,
        conversations,
        messages,
        failedMessages,
      },
      retained: { subscriptions: subscriptionIds.length, payments, webhookEvents },
      provider: { liveSubscriptions: live.length, customers: customers.size },
    };
  }

  async execute(userId: string, options: { requestedBy: string }): Promise<DeletionResult> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        phone: true,
        individualProfile: { select: { cpf: true } },
        businessProfile: { select: { cnpj: true, companyName: true, tradeName: true } },
        whatsappContacts: { select: { phoneNumber: true } },
        subscriptions: {
          select: {
            id: true,
            status: true,
            provider: true,
            providerSubscriptionId: true,
            providerCustomerId: true,
          },
        },
      },
    });
    if (!user) throw new NotFoundException('Conta não encontrada.');

    const ours = user.subscriptions.filter((sub) => sub.provider === this.provider.name);
    const subscriptionIds = user.subscriptions.map((sub) => sub.id);

    // 1. Asaas primeiro. Se não cancelar, nada local foi tocado.
    const canceledAtProvider = new Set<string>();
    for (const sub of ours) {
      if (!sub.providerSubscriptionId || !LIVE_STATUSES.includes(sub.status)) continue;
      try {
        await this.provider.cancelSubscription({
          providerSubscriptionId: sub.providerSubscriptionId,
        });
        canceledAtProvider.add(sub.providerSubscriptionId);
      } catch (error) {
        if (error instanceof PaymentProviderError) {
          throw new ServiceUnavailableException(
            'Não foi possível cancelar a assinatura no Asaas. Nenhum dado foi excluído; tente de novo.',
          );
        }
        throw error;
      }
    }

    // O que identifica o titular dentro de textos livres e JSON.
    const identifiers = [
      user.id,
      user.email,
      user.phone ?? '',
      digits(user.phone),
      user.individualProfile?.cpf ?? '',
      digits(user.individualProfile?.cpf),
      user.businessProfile?.cnpj ?? '',
      digits(user.businessProfile?.cnpj),
      // Nome em texto livre (descrição da cobrança, mensagem de erro do PSP).
      user.name,
      user.businessProfile?.companyName ?? '',
      user.businessProfile?.tradeName ?? '',
      ...user.whatsappContacts.flatMap((contact) => [
        contact.phoneNumber,
        digits(contact.phoneNumber),
      ]),
      // A Meta ainda entrega parte dos celulares sem o nono dígito: o texto retido
      // pode trazer o número nesse formato.
      ...this.phoneNumbers(user.phone, user.whatsappContacts).flatMap((e164) => [
        e164,
        digits(e164),
      ]),
    ];
    const hashes = this.phoneHashes(user.phone, user.whatsappContacts);

    // 2. Transação única.
    const done = await this.prisma
      .$transaction(async (tx) => {
        // O processador de webhook trava a assinatura do mesmo jeito: um aviso do
        // PSP que chega no meio da exclusão espera, e depois só registra a cobrança.
        for (const id of [...subscriptionIds].sort()) await lockSubscription(tx, id);

        // Trava o usuário **depois** das assinaturas (a ordem do webhook, que trava a
        // assinatura e só então grava o pagamento com a chave do usuário: o contrário
        // daria deadlock). Duas coisas dependem desta trava:
        // - outra exclusão do mesmo usuário (duplo clique, tela e script) pode ter
        //   acabado entre a leitura e aqui: não há mais o que excluir;
        // - um checkout concorrente insere a assinatura com uma chave estrangeira para
        //   o usuário, que espera esta trava: ou ele grava antes e a releitura abaixo o
        //   vê, ou grava depois e falha por o usuário já não existir.
        const lockedUser = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "users" WHERE "id" = ${user.id} FOR UPDATE`;
        if (lockedUser.length === 0) throw new NotFoundException('Conta não encontrada.');
        // A leitura de antes do PSP pode estar velha: um webhook pode ter ativado
        // uma assinatura `pending` (e gravado o id do PSP) ou uma nova ter sido
        // criada nesse intervalo. Reler já com as linhas travadas; se há algo vivo
        // que o laço do PSP não viu, abortar (a transação desfaz) e deixar tentar
        // de novo, em vez de apagar o usuário com uma assinatura cobrando.
        const current = await tx.subscription.findMany({
          where: { userId: user.id },
          select: { id: true, status: true, provider: true, providerSubscriptionId: true },
        });
        const known = new Set(subscriptionIds);
        const unseen = current.some(
          (sub) =>
            !known.has(sub.id) ||
            (sub.provider === this.provider.name &&
              LIVE_STATUSES.includes(sub.status) &&
              !!sub.providerSubscriptionId &&
              !canceledAtProvider.has(sub.providerSubscriptionId)),
        );
        if (unseen) {
          throw new ConflictException(
            'A assinatura mudou durante a exclusão. Nenhum dado foi excluído; tente de novo.',
          );
        }

        // a. Cobrança: cancelar localmente o que ainda cobrava e deixar a trilha.
        const live = current.filter((sub) => LIVE_STATUSES.includes(sub.status));
        for (const sub of live) {
          await tx.subscription.update({
            where: { id: sub.id },
            data: {
              status: SubscriptionStatus.canceled,
              canceledAt: new Date(),
              cancelAtPeriodEnd: false,
            },
          });
          await this.subscriptionAudit.record(
            {
              subscriptionId: sub.id,
              action: 'account_deleted',
              previousStatus: sub.status,
              newStatus: SubscriptionStatus.canceled,
              actor: `privacy:${options.requestedBy}`,
              reason: 'exclusão de conta a pedido do titular',
            },
            tx,
          );
        }

        // Pagou há pouco: o direito de arrependimento ainda vale e o estorno é feito no
        // cliente do Asaas, que por isso não pode ser apagado agora.
        const recentlyPaid = await tx.payment.findMany({
          where: {
            userId: user.id,
            status: PaymentStatus.paid,
            paidAt: { gte: new Date(Date.now() - (REFUND_WINDOW_DAYS + 2) * 86_400_000) },
          },
          select: { paidAt: true },
        });
        const refundWindowOpen = recentlyPaid.some(
          (row) => refundWindowOf(row.paidAt).withinRefundWindow === true,
        );

        // O motivo da recusa é texto do PSP e fica na assinatura retida.
        const reasons = await tx.subscription.findMany({
          where: { id: { in: subscriptionIds }, lastPaymentFailureReason: { not: null } },
          select: { id: true, lastPaymentFailureReason: true },
        });
        for (const row of reasons) {
          await tx.subscription.update({
            where: { id: row.id },
            data: {
              lastPaymentFailureReason: redactText(row.lastPaymentFailureReason ?? '', identifiers),
            },
          });
        }

        // b. Dado pessoal fora do que a lei manda reter.
        const webhookEventsScrubbed = await this.scrubBilling(tx, {
          subscriptionIds,
          providerRefs: user.subscriptions.flatMap((sub) =>
            [sub.providerSubscriptionId, sub.providerCustomerId].filter((id): id is string => !!id),
          ),
          userId: user.id,
          identifiers,
        });

        // c. WhatsApp e IA: SetNull, o banco não leva sozinho. A conversa é apagada
        // por `userId`, e não só pela cascata do contato: o contato pode ter mudado
        // de dono e a conversa ficar sob outro.
        const conversations = await tx.aiConversation.deleteMany({ where: { userId: user.id } });
        // Todos os contatos do usuário, inclusive os revogados: um revogado ainda
        // guarda o telefone (único) e travaria um novo cadastro com o mesmo número.
        const contacts = await tx.whatsappContact.deleteMany({ where: { userId: user.id } });
        const failed =
          hashes.length > 0
            ? await tx.opsFailedMessage.deleteMany({ where: { phoneHash: { in: hashes } } })
            : { count: 0 };

        const payments = await tx.payment.count({ where: { userId: user.id } });

        // d. O usuário. A cascata leva o resto; subscriptions e payments ficam, com
        // user_id nulo.
        await tx.user.delete({ where: { id: user.id } });

        return {
          webhookEventsScrubbed,
          conversationsDeleted: conversations.count,
          whatsappContactsDeleted: contacts.count,
          failedMessagesDeleted: failed.count,
          paymentsRetained: payments,
          subscriptionsCanceled: live.length,
          refundWindowOpen,
          // Só quem já tem assinatura no PSP chegou a ser cobrado: um checkout aberto e nunca pago não.
          hadPaidSubscription: live.some(
            (sub) => sub.provider !== null && !!sub.providerSubscriptionId,
          ),
        };
      }, DELETION_TX_OPTIONS)
      .catch((error: unknown) => {
        // O Asaas já cancelou (não há como desfazer): a conta segue intacta e as
        // assinaturas locais ainda parecem vivas, até a reconciliação as fechar.
        // Fica o rastro para quem investigar.
        if (canceledAtProvider.size > 0 && !(error instanceof NotFoundException)) {
          this.logger.error(
            `account_deletion_failed_after_provider_cancel ${JSON.stringify({
              userId: user.id,
              canceledAtProvider: [...canceledAtProvider],
              error: (error as Error).message,
            })}`,
          );
        }
        throw error;
      });

    // 3. Melhor esforço, depois do commit.
    let providerCustomersDeleted = 0;
    let providerCustomersFailed = 0;
    let providerCustomersKept = 0;
    const customers = new Set(
      ours.map((sub) => sub.providerCustomerId).filter((id): id is string => !!id),
    );
    for (const customerId of customers) {
      if (done.refundWindowOpen) {
        // Não é falha: o `BillingRetentionService` apaga o cliente depois do prazo.
        providerCustomersKept += 1;
        this.logger.log(
          `provider_customer_kept ${JSON.stringify({ customerId, reason: 'refund_window_open' })}`,
        );
        continue;
      }
      try {
        await this.provider.deleteCustomer(customerId);
        providerCustomersDeleted += 1;
      } catch (error) {
        providerCustomersFailed += 1;
        this.logger.warn(
          `Cliente ${customerId} não removido do PSP (a exclusão da conta seguiu): ${(error as Error).message}`,
        );
      }
    }

    let emailSent = false;
    try {
      await this.mail.sendAccountDeleted({
        to: user.email,
        name: user.name,
        hadSubscription: done.hadPaidSubscription,
      });
      emailSent = true;
    } catch (error) {
      this.logger.warn(
        `Conta excluída, mas o aviso por e-mail não saiu: ${(error as Error).message}`,
      );
    }

    const result: DeletionResult = {
      userId: user.id,
      requestedBy: options.requestedBy,
      subscriptionsCanceled: done.subscriptionsCanceled,
      paymentsRetained: done.paymentsRetained,
      webhookEventsScrubbed: done.webhookEventsScrubbed,
      whatsappContactsDeleted: done.whatsappContactsDeleted,
      conversationsDeleted: done.conversationsDeleted,
      failedMessagesDeleted: done.failedMessagesDeleted,
      providerCustomersDeleted,
      providerCustomersFailed,
      providerCustomersKept,
      emailSent,
    };
    // A prova da exclusão: o `user_security_events` sai com a conta e o
    // `ops_audit_log` exige um operador. Sem e-mail, nome nem telefone.
    this.logger.log(`account_deleted ${JSON.stringify(result)}`);
    return result;
  }

  private phoneHashes(
    userPhone: string | null,
    contacts: Array<{ phoneNumber: string }>,
  ): string[] {
    const hashes = this.phoneNumbers(userPhone, contacts).map((phone) => hashPhone(phone));
    return [...new Set(hashes.filter((hash): hash is string => hash !== null))];
  }

  /** Cada telefone do titular em E.164, com a variante sem/com o nono dígito. */
  private phoneNumbers(
    userPhone: string | null,
    contacts: Array<{ phoneNumber: string }>,
  ): string[] {
    const phones = [userPhone, ...contacts.map((contact) => contact.phoneNumber)].filter(
      (phone): phone is string => !!phone,
    );
    const normalized = phones.map((phone) => normalizePhone(phone)).filter((phone) => !!phone);
    return [...new Set(normalized.flatMap((phone) => phoneVariants(phone)))];
  }

  /**
   * Tira o dado pessoal dos eventos de webhook e das auditorias da cobrança que
   * fica retida. Os eventos são achados por `subscriptionId` **e** pelo texto do
   * payload (ids do PSP e id do usuário, que o PSP devolve como `externalReference`):
   * parte deles nunca foi ligada a uma assinatura. Os achados sem vínculo passam a
   * apontar para uma assinatura do usuário, para a retenção apagá-los junto dela.
   */
  private async scrubBilling(
    tx: Prisma.TransactionClient,
    input: {
      subscriptionIds: string[];
      providerRefs: string[];
      userId: string;
      identifiers: string[];
    },
  ): Promise<number> {
    const patterns = [input.userId, ...input.providerRefs].map(likePattern);
    const found = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "payment_webhook_events"
      WHERE "subscription_id" = ANY(${input.subscriptionIds}::text[])
         OR "sanitized_payload"::text ILIKE ANY(${patterns}::text[])`;

    const fallbackSubscription = input.subscriptionIds[0] ?? null;
    for (let i = 0; i < found.length; i += 200) {
      const rows = await tx.paymentWebhookEvent.findMany({
        where: { id: { in: found.slice(i, i + 200).map((row) => row.id) } },
        select: { id: true, sanitizedPayload: true, lastError: true, subscriptionId: true },
      });
      for (const row of rows) {
        await tx.paymentWebhookEvent.update({
          where: { id: row.id },
          data: {
            sanitizedPayload:
              row.sanitizedPayload === null
                ? undefined
                : (redactPersonalData(
                    row.sanitizedPayload,
                    input.identifiers,
                  ) as Prisma.InputJsonValue),
            lastError:
              row.lastError === null ? undefined : redactText(row.lastError, input.identifiers),
            subscriptionId: row.subscriptionId ?? fallbackSubscription ?? undefined,
          },
        });
      }
    }

    const audits = await tx.subscriptionAudit.findMany({
      where: { subscriptionId: { in: input.subscriptionIds } },
      select: { id: true, reason: true, actor: true, metadata: true },
    });
    for (const audit of audits) {
      await tx.subscriptionAudit.update({
        where: { id: audit.id },
        data: {
          reason: audit.reason === null ? undefined : redactText(audit.reason, input.identifiers),
          actor: audit.actor === null ? undefined : redactText(audit.actor, input.identifiers),
          metadata:
            audit.metadata === null
              ? undefined
              : (redactPersonalData(audit.metadata, input.identifiers) as Prisma.InputJsonValue),
        },
      });
    }
    return found.length;
  }
}
