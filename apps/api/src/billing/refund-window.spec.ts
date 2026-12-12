import { REFUND_WINDOW_DAYS } from './billing.constants';
import { refundWindowOf } from './refund-window';

// 12h UTC = 09h em Brasília; 02h UTC = 23h do dia anterior em Brasília.
const at = (iso: string) => new Date(iso);

describe('refundWindowOf', () => {
  it('pagou hoje: 0 dia, dentro', () => {
    expect(refundWindowOf(at('2026-12-12T12:00:00Z'), at('2026-12-12T20:00:00Z'))).toEqual({
      daysSincePaid: 0,
      withinRefundWindow: true,
    });
  });

  it('o último dia do prazo ainda vale; o seguinte já passou', () => {
    const paid = at('2026-12-01T12:00:00Z');
    const last = refundWindowOf(paid, at(`2026-12-0${1 + REFUND_WINDOW_DAYS}T23:00:00Z`));
    expect(last).toEqual({ daysSincePaid: REFUND_WINDOW_DAYS, withinRefundWindow: true });

    const after = refundWindowOf(paid, at(`2026-12-0${2 + REFUND_WINDOW_DAYS}T12:00:00Z`));
    expect(after.withinRefundWindow).toBe(false);
  });

  it('conta o dia de Brasília, não o de UTC', () => {
    // Pagou às 23h do dia 1 em Brasília (02h UTC do dia 2).
    const paid = at('2026-12-02T02:00:00Z');
    // 23h30 em Brasília, ainda o mesmo dia.
    expect(refundWindowOf(paid, at('2026-12-02T02:30:00Z')).daysSincePaid).toBe(0);
    // Meia-noite em Brasília: virou o dia, com 1h de diferença. Em UTC os dois
    // instantes caem no dia 2 e a conta daria 0.
    expect(refundWindowOf(paid, at('2026-12-02T03:00:00Z')).daysSincePaid).toBe(1);
  });

  it('sem data de pagamento não dá para dizer: nem dentro, nem fora', () => {
    expect(refundWindowOf(null)).toEqual({ daysSincePaid: null, withinRefundWindow: null });
  });

  it('data de pagamento no futuro não vira número negativo', () => {
    expect(
      refundWindowOf(at('2026-12-20T12:00:00Z'), at('2026-12-12T12:00:00Z')).daysSincePaid,
    ).toBe(0);
  });
});
