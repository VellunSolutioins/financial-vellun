/** Fatia por categoria (Recorrências e Parcelamentos), sem depender do `recharts`. */
export interface CategoryShare {
  categoryId: string | null;
  categoryName: string;
  color: string | null;
  total: number;
  percentage: number;
}

const CATEGORY_COLORS = [
  '#10b981',
  '#3b82f6',
  '#f59e0b',
  '#8b5cf6',
  '#ec4899',
  '#ef4444',
  '#14b8a6',
];

/** Cor da categoria; sem cor própria, uma da paleta pela posição. */
export function categoryDonutColor(c: CategoryShare, i: number) {
  return c.color ?? CATEGORY_COLORS[i % CATEGORY_COLORS.length];
}
