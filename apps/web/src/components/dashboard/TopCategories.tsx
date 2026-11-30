'use client';
import { cn } from '@/lib/utils';
import { categoryColor, type CategorySlice } from '@/components/dashboard/category-color';

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

/** Quantas categorias aparecem antes de o resto virar uma linha só (padrão). */
const VISIBLE = 5;

interface Row {
  key: string;
  name: string;
  total: number;
  color: string;
}

/**
 * Resumo de "pra onde foi o dinheiro": as maiores categorias em uma linha cada
 * (nome, pontilhado e valor, com a barra embaixo) e o resto somado em "Outras". A barra é relativa à
 * maior linha, para comparar de relance; o detalhe por categoria fica na
 * análise completa.
 */
export function TopCategories({
  slices,
  label = 'Gastos do mês por categoria',
  emptyText = 'Sem gastos neste mês.',
  visible = VISIBLE,
  othersLabel,
  plain = false,
}: {
  slices: CategorySlice[];
  label?: string;
  emptyText?: string;
  /** Quantas categorias aparecem uma a uma. */
  visible?: number;
  /** Nome da linha que soma o resto; sem ele, "Mais N categorias". */
  othersLabel?: string;
  /** Versão enxuta: só nome, valor e barra (sem bolinha de cor nem pontilhado). */
  plain?: boolean;
}) {
  const items = slices.filter((s) => s.total > 0).sort((a, b) => b.total - a.total);
  if (items.length === 0) {
    return <p className="py-6 text-center text-sm text-muted-foreground">{emptyText}</p>;
  }

  // Sem nome fixo, com uma categoria a mais que o limite, mostra todas: "Mais 1
  // categoria" não ajuda. Com nome fixo ("Outras categorias"), o limite vale sempre.
  const head = !othersLabel && items.length <= visible + 1 ? items : items.slice(0, visible);
  const rest = items.slice(head.length);
  const rows: Row[] = head.map((s) => ({
    key: s.categoryId ?? 'none',
    name: s.categoryName,
    total: s.total,
    color: categoryColor(s.categoryId, s.color),
  }));
  if (rest.length > 0) {
    rows.push({
      key: 'others',
      name: othersLabel ?? `Mais ${rest.length} categorias`,
      total: rest.reduce((sum, s) => sum + s.total, 0),
      color: 'hsl(var(--muted-foreground))',
    });
  }
  const max = Math.max(...rows.map((r) => r.total));

  return (
    <ul className="space-y-4" aria-label={label}>
      {rows.map((row) => (
        <li key={row.key}>
          {/* Linha de extrato: nome, pontilhado e valor. */}
          <div className="flex items-baseline gap-2 text-sm">
            {!plain && (
              <span
                className="h-2 w-2 shrink-0 translate-y-[-1px] rounded-full"
                style={{ backgroundColor: row.color }}
                aria-hidden
              />
            )}
            <span className="min-w-0 truncate">{row.name}</span>
            <span
              className={cn(
                'min-w-4 flex-1',
                !plain && 'translate-y-[-3px] border-b border-dotted border-muted-foreground/40',
              )}
              aria-hidden
            />
            <span className="shrink-0 font-medium tabular-nums">{currency.format(row.total)}</span>
          </div>
          {/* A barra repete o valor: fica fora da leitura assistiva. */}
          <div
            className={cn('mt-1.5 h-1 overflow-hidden rounded-full bg-muted', !plain && 'ml-4')}
            aria-hidden
          >
            <div
              className="h-full rounded-full"
              style={{ width: `${(row.total / max) * 100}%`, backgroundColor: row.color }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
