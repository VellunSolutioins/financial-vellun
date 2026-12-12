import { BadRequestException, ForbiddenException, Injectable, Inject } from '@nestjs/common';
import { OpsAuditResult, PaymentStatus, Prisma } from '@prisma/client';

import { refundWindowOf } from '../../billing/refund-window';
import { PaymentService } from '../../billing/services/payment.service';
import {
  PAYMENT_PROVIDER,
  PaymentProvider,
} from '../../billing/providers/payment-provider.interface';
import { PrismaService } from '../../prisma/prisma.service';
import { OpsAuditService } from '../audit/ops-audit.service';
import { CurrentOpsOperator } from '../auth/decorators/current-operator.decorator';
import { Paginated } from '../failures/ops-failures-query.service';
import { OPS_AUDIT_ACTIONS, OPS_AUDIT_TARGETS } from '../ops.constants';
import { maskEmail, maskName } from '../payments/payment-masking';
import { SearchBillingPaymentsDto } from './dto/search-billing-payments.dto';

/** Um pagamento na tela de estorno. */
export interface BillingPaymentItem {
  id: string;
  providerPaymentId: string | null;
  /** Duas casas, ponto decimal. */
  amount: string;
  currency: string;
  status: PaymentStatus;
  paidAt: Date | null;
  daysSincePaid: number | null;
  /** `null` sem data de pagamento. Informativo: fora do prazo ainda se pode estornar, com motivo. */
  withinRefundWindow: boolean | null;
  planName: string | null;
  subscriptionStatus: string | null;
  /** `null`: conta excluída. A cobrança é retida sem identificar ninguém. */
  userId: string | null;
  /** Mascarados, a não ser para quem tem `canViewSensitive`. */
  userEmail: string;
  userName: string;
  /** Já houve um pedido de estorno bem-sucedido por aqui. O Asaas pode ainda não ter concluído. */
  refundRequested: boolean;
  refundable: boolean;
  refundBlockedReason: string | null;
  /**
   * O estorno, ao concluir, cancela a assinatura: é o pagamento mais recente dela
   * (a regra é a do webhook). `null` quando não dá para dizer.
   */
  cancelsSubscription: boolean | null;
}

/** O que a tela mostra no lugar de nome e e-mail quando a conta foi excluída. */
export const DELETED_ACCOUNT = '(conta excluída)';

const INCLUDE = {
  user: { select: { email: true, name: true } },
  subscription: { select: { status: true, plan: { select: { name: true } } } },
} satisfies Prisma.PaymentInclude;

/**
 * Busca de pagamentos (não de eventos de webhook) para estornar.
 *
 * Achar por e-mail é identificar um cliente: exige `canViewSensitive` e grava
 * auditoria de visualização. Sem a permissão, só a busca por id, com nome e
 * e-mail mascarados.
 */
@Injectable()
export class OpsBillingPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: OpsAuditService,
    private readonly payments: PaymentService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  async search(
    filtros: SearchBillingPaymentsDto,
    operator: CurrentOpsOperator,
  ): Promise<Paginated<BillingPaymentItem>> {
    const email = filtros.email?.trim();
    const paymentId = filtros.paymentId?.trim();
    if (Boolean(email) === Boolean(paymentId)) {
      throw new BadRequestException(
        'Informe o e-mail do cliente ou o id do pagamento (um dos dois).',
      );
    }
    if (email && !operator.canViewSensitive) {
      throw new ForbiddenException(
        'Buscar por e-mail exige permissão para ver dados sensíveis. Busque pelo id do pagamento.',
      );
    }

    const page = filtros.page ?? 1;
    const pageSize = filtros.pageSize ?? 10;
    const where: Prisma.PaymentWhereInput = email
      ? { user: { email: { equals: email, mode: 'insensitive' } } }
      : { OR: [{ id: paymentId }, { providerPaymentId: paymentId }] };

    const [rows, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        include: INCLUDE,
        orderBy: [{ paidAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.payment.count({ where }),
    ]);

    const requested = await this.refundRequestedIds(rows.map((row) => row.id));
    const items = await Promise.all(
      rows.map((row) => this.toItem(row, requested.has(row.id), operator.canViewSensitive)),
    );

    // Só há o que revelar em pagamento que ainda tem dono.
    const owned = rows.find((row) => row.userId !== null);
    if (operator.canViewSensitive && owned) {
      await this.audit.recordBestEffort({
        operatorId: operator.id,
        action: OPS_AUDIT_ACTIONS.paymentsViewed,
        targetType: OPS_AUDIT_TARGETS.user,
        targetId: owned.userId,
        reason: 'busca de pagamentos para estorno, com dados em claro',
        result: OpsAuditResult.success,
      });
    }

    return { items, total, page, pageSize };
  }

  /** Ids (dos informados) que já têm um estorno pedido com sucesso na auditoria. */
  async refundRequestedIds(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.prisma.opsAuditLog.findMany({
      where: {
        action: OPS_AUDIT_ACTIONS.paymentRefunded,
        result: OpsAuditResult.success,
        targetId: { in: ids },
      },
      select: { targetId: true },
    });
    return new Set(rows.map((row) => row.targetId).filter((id): id is string => id !== null));
  }

  /** Por que este pagamento não pode ser estornado agora; `null` se pode. */
  refundBlockedReason(
    payment: { provider: string; providerPaymentId: string | null; status: PaymentStatus },
    alreadyRequested: boolean,
  ): string | null {
    if (payment.provider !== this.provider.name) return 'Pagamento de outro provedor.';
    if (!payment.providerPaymentId) return 'Pagamento sem id no provedor.';
    if (payment.status === PaymentStatus.refunded) return 'Já estornado.';
    if (payment.status !== PaymentStatus.paid) return 'Só pagamento pago pode ser estornado.';
    if (alreadyRequested) return 'O estorno já foi pedido. Aguarde o Asaas concluir.';
    return null;
  }

  /** O estorno deste pagamento cancela a assinatura? Mesma regra do webhook. */
  async cancelsSubscription(payment: {
    subscriptionId: string | null;
    providerPaymentId: string | null;
    dueAt: Date | null;
    subscription: { status: string } | null;
  }): Promise<boolean | null> {
    if (!payment.subscriptionId || !payment.subscription || !payment.providerPaymentId) return null;
    if (payment.subscription.status === 'canceled') return false;
    const newer = await this.payments.hasNewerDecisiveCharge(
      payment.subscriptionId,
      payment.providerPaymentId,
      payment.dueAt,
    );
    return !newer;
  }

  private async toItem(
    row: Prisma.PaymentGetPayload<{ include: typeof INCLUDE }>,
    alreadyRequested: boolean,
    reveal: boolean,
  ): Promise<BillingPaymentItem> {
    const window = refundWindowOf(row.paidAt);
    const blocked = this.refundBlockedReason(row, alreadyRequested);
    return {
      id: row.id,
      providerPaymentId: row.providerPaymentId,
      amount: row.amount.toFixed(2),
      currency: row.currency,
      status: row.status,
      paidAt: row.paidAt,
      daysSincePaid: window.daysSincePaid,
      withinRefundWindow: window.withinRefundWindow,
      planName: row.subscription?.plan.name ?? null,
      subscriptionStatus: row.subscription?.status ?? null,
      userId: row.userId,
      userEmail: row.user ? (reveal ? row.user.email : maskEmail(row.user.email)) : DELETED_ACCOUNT,
      userName: row.user ? (reveal ? row.user.name : maskName(row.user.name)) : DELETED_ACCOUNT,
      refundRequested: alreadyRequested,
      refundable: blocked === null,
      refundBlockedReason: blocked,
      cancelsSubscription: blocked === null ? await this.cancelsSubscription(row) : null,
    };
  }
}
