'use client';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

/**
 * Barras de receitas × gastos do dashboard pessoal (por mês ou por dia).
 * Fica num arquivo próprio para o `recharts` (~115 KB gzip) só ser baixado
 * quando a análise completa abre — ver `IncomeExpenseBarsLazy`.
 */

/** Altura do gráfico; o espaço reservado enquanto ele carrega usa a mesma. */
export const INCOME_EXPENSE_BARS_HEIGHT = 240;

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function tooltipCurrency(v: unknown) {
  return typeof v === 'number' ? currency.format(v) : String(v);
}

interface Props {
  data: { income: number; expense: number }[];
  /** Campo de cada item usado no eixo X. */
  xKey: string;
  /** Muitas barras (os dias do mês): barras mais finas e rótulo sim, rótulo não. */
  dense?: boolean;
  labelFormatter?: (label: unknown) => string;
}

export function IncomeExpenseBars({ data, xKey, dense = false, labelFormatter }: Props) {
  const radius: [number, number, number, number] = dense ? [3, 3, 0, 0] : [6, 6, 0, 0];
  return (
    <ResponsiveContainer width="100%" height={INCOME_EXPENSE_BARS_HEIGHT}>
      <BarChart data={data} barGap={dense ? 1 : 2}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
        <XAxis
          dataKey={xKey}
          tick={{ fontSize: dense ? 10 : 11 }}
          interval={dense ? 1 : undefined}
          axisLine={false}
          tickLine={false}
        />
        <YAxis tick={{ fontSize: 11 }} width={48} axisLine={false} tickLine={false} />
        <Tooltip
          formatter={tooltipCurrency}
          cursor={{ fill: 'hsl(var(--muted))' }}
          labelFormatter={labelFormatter}
        />
        <Bar dataKey="income" name="Receitas" fill="#10b981" radius={radius} />
        <Bar dataKey="expense" name="Gastos" fill="#f43f5e" radius={radius} />
      </BarChart>
    </ResponsiveContainer>
  );
}
