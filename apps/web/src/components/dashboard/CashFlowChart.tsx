'use client';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatDateBR } from '@/lib/utils';

/**
 * Fluxo de caixa do dashboard empresarial. Arquivo próprio para o `recharts`
 * ser carregado à parte (`CashFlowChartLazy`).
 */

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

interface Props {
  data: { date: string; income: number; expense: number; balance: number }[];
}

export function CashFlowChart({ data }: Props) {
  return (
    <ResponsiveContainer width="100%" height={260}>
      <AreaChart data={data}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis
          dataKey="date"
          tick={{ fontSize: 12 }}
          tickFormatter={(d: string) => formatDateBR(d, { day: '2-digit', month: '2-digit' })}
        />
        <YAxis tick={{ fontSize: 12 }} />
        <Tooltip
          formatter={(v) => (typeof v === 'number' ? currency.format(v) : String(v))}
          labelFormatter={(d) => formatDateBR(d as string)}
        />
        <Legend />
        <Area
          type="monotone"
          dataKey="income"
          name="Receitas"
          stroke="#10b981"
          fill="#10b981"
          fillOpacity={0.2}
        />
        <Area
          type="monotone"
          dataKey="expense"
          name="Despesas"
          stroke="#ef4444"
          fill="#ef4444"
          fillOpacity={0.2}
        />
        <Area
          type="monotone"
          dataKey="balance"
          name="Saldo acumulado"
          stroke="#3b82f6"
          fill="#3b82f6"
          fillOpacity={0.1}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
