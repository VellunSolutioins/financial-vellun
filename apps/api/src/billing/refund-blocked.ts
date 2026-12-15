import { PaymentStatus } from '@prisma/client';

export interface RefundablePayment {
  provider: string;
  providerPaymentId: string | null;
  status: PaymentStatus;
  refundRequestedAt: Date | null;
}

/**
 * Por que este pagamento não pode ser estornado agora; `null` se pode.
 *
 * A mesma regra vale para o `/ops` e para o pedido do cliente. O pedido anterior
 * conta mesmo com o status ainda `paid`: o PSP só muda o status quando o estorno
 * conclui, o que leva dias.
 */
export function refundBlockedReason(
  payment: RefundablePayment,
  providerName: string,
): string | null {
  if (payment.provider !== providerName) return 'Pagamento de outro provedor.';
  if (!payment.providerPaymentId) return 'Pagamento sem id no provedor.';
  if (payment.status === PaymentStatus.refunded) return 'Já estornado.';
  if (payment.status !== PaymentStatus.paid) return 'Só pagamento pago pode ser estornado.';
  if (payment.refundRequestedAt) return 'O estorno já foi pedido. Aguarde o Asaas concluir.';
  return null;
}
