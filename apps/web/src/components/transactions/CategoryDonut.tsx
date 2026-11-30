'use client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CategoryDonutPieLazy } from '@/components/dashboard/lazy-charts';
import { type CategoryShare, categoryDonutColor } from '@/components/transactions/category-share';

export type { CategoryShare };

function formatCurrency(v: number) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);
}

interface Props {
  title: string;
  subtitle?: string;
  data: CategoryShare[];
}

/**
 * Rosca + legenda "valor · %" por categoria (Recorrências e Parcelamentos).
 * A rosca (`recharts`) carrega à parte; a legenda já aparece com os números.
 */
export function CategoryDonut({ title, subtitle, data }: Props) {
  return (
    <Card className="rounded-2xl">
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
      </CardHeader>
      <CardContent>
        <div className="flex flex-col items-center gap-4 sm:flex-row">
          <div className="w-full sm:max-w-[180px]">
            <CategoryDonutPieLazy data={data} />
          </div>
          <ul className="w-full space-y-2 text-sm sm:w-auto">
            {data.map((c, i) => (
              <li
                key={c.categoryId ?? `sem-${i}`}
                className="flex items-center justify-between gap-4"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: categoryDonutColor(c, i) }}
                  />
                  <span className="truncate">{c.categoryName}</span>
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {formatCurrency(c.total)} · {c.percentage.toFixed(0)}%
                </span>
              </li>
            ))}
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}
