'use client';
import dynamic from 'next/dynamic';

/**
 * Gráficos com `recharts` carregados sob demanda: a biblioteca tem ~115 KB
 * gzip e não deve pesar na primeira carga das telas (plano 019, item 1.2).
 * Enquanto o chunk chega, um bloco da mesma altura segura o lugar — sem
 * deslocar o que vem embaixo.
 */

function ChartPlaceholder({ height }: { height: number }) {
  return (
    <div aria-hidden className="w-full animate-pulse rounded-lg bg-muted/40" style={{ height }} />
  );
}

export const IncomeExpenseBarsLazy = dynamic(
  () => import('./IncomeExpenseBars').then((m) => m.IncomeExpenseBars),
  { ssr: false, loading: () => <ChartPlaceholder height={240} /> },
);

export const CashFlowChartLazy = dynamic(
  () => import('./CashFlowChart').then((m) => m.CashFlowChart),
  { ssr: false, loading: () => <ChartPlaceholder height={260} /> },
);

export const CategoryDonutPieLazy = dynamic(
  () => import('../transactions/CategoryDonutPie').then((m) => m.CategoryDonutPie),
  { ssr: false, loading: () => <ChartPlaceholder height={180} /> },
);
