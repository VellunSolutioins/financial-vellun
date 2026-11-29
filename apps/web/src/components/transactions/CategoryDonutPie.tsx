'use client';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';

import { type CategoryShare, categoryDonutColor } from '@/components/transactions/category-share';

/**
 * A rosca do `CategoryDonut`. Arquivo próprio para o `recharts` ser carregado
 * à parte (`CategoryDonutPieLazy`); a legenda ao lado aparece antes.
 */

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function tooltipCurrency(v: unknown) {
  return typeof v === 'number' ? currency.format(v) : String(v);
}

export function CategoryDonutPie({ data }: { data: CategoryShare[] }) {
  return (
    <ResponsiveContainer width="100%" height={180}>
      <PieChart>
        <Pie data={data} dataKey="total" nameKey="categoryName" innerRadius={45} outerRadius={75}>
          {data.map((c, i) => (
            <Cell key={c.categoryId ?? `sem-${i}`} fill={categoryDonutColor(c, i)} />
          ))}
        </Pie>
        <Tooltip formatter={tooltipCurrency} />
      </PieChart>
    </ResponsiveContainer>
  );
}
