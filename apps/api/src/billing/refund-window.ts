import { REFUND_WINDOW_DAYS } from './billing.constants';

const SAO_PAULO_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Dia de calendário em Brasília como número de dias desde 1970 (sem fuso no meio da conta). */
function calendarDay(date: Date): number {
  const [year, month, day] = SAO_PAULO_DAY.format(date).split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

export interface RefundWindow {
  /** Dias de calendário (Brasília) entre o pagamento e `now`. Pagou hoje = 0. `null` sem `paidAt`. */
  daysSincePaid: number | null;
  /** `null` quando não há data de pagamento: não dá para dizer, e isso não é "fora". */
  withinRefundWindow: boolean | null;
}

/**
 * Onde o pagamento está em relação ao prazo de arrependimento.
 *
 * Conta dias de **calendário em Brasília**, a partir do dia do pagamento, e o
 * último dia do prazo ainda vale (pagou dia 1, o dia 8 está dentro): na dúvida
 * entre 7 dias e 7 dias e algumas horas, o critério favorece o cliente.
 *
 * É informativo: estornar fora do prazo é permitido, com justificativa.
 */
export function refundWindowOf(paidAt: Date | null, now: Date = new Date()): RefundWindow {
  if (!paidAt) return { daysSincePaid: null, withinRefundWindow: null };
  const daysSincePaid = Math.max(0, calendarDay(now) - calendarDay(paidAt));
  return { daysSincePaid, withinRefundWindow: daysSincePaid <= REFUND_WINDOW_DAYS };
}
