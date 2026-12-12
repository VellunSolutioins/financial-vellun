/**
 * Planos à venda, lidos pela página pública de Termos de Serviço.
 *
 * Roda **no servidor** (o `fetch` é de um Server Component), sem cookie nem
 * sessão: quem lê os Termos pode nem ter conta. Por isso não passa pelo
 * `api-client`, que é do navegador e leva credenciais.
 *
 * A página nunca pode depender de a API estar no ar: qualquer falha devolve
 * `null`, e quem chama escreve o texto sem números em vez de um valor velho.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

/**
 * Quanto tempo a página guarda a lista antes de perguntar de novo à API.
 * `termos/page.tsx` repete este número como literal em `export const revalidate`
 * (o Next não aceita constante ali): mude os dois juntos.
 */
const PUBLIC_PLANS_REVALIDATE_SECONDS = 3600;

/** Uma API lenta não pode segurar o build nem a renderização da página. */
const FETCH_TIMEOUT_MS = 5_000;

export interface PublicPlan {
  name: string;
  /** Decimal em string com duas casas, como a API serializa (`"49.90"`). */
  price: string;
  currency: string;
  interval: 'monthly' | 'annual';
}

function isPublicPlan(value: unknown): value is PublicPlan {
  if (typeof value !== 'object' || value === null) return false;
  const plan = value as Record<string, unknown>;
  return (
    typeof plan.name === 'string' &&
    plan.name.length > 0 &&
    typeof plan.price === 'string' &&
    Number.isFinite(Number(plan.price)) &&
    typeof plan.currency === 'string' &&
    /^[A-Z]{3}$/.test(plan.currency) &&
    (plan.interval === 'monthly' || plan.interval === 'annual')
  );
}

/**
 * Lista de planos à venda, ou `null` se a API falhou ou respondeu algo
 * inesperado. Lista vazia também vira `null`: "nenhum plano" nos Termos seria
 * pior do que não citar valores.
 */
export async function fetchPublicPlans(): Promise<PublicPlan[] | null> {
  try {
    const response = await fetch(`${API_URL}/billing/public-plans`, {
      next: { revalidate: PUBLIC_PLANS_REVALIDATE_SECONDS },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;

    const body: unknown = await response.json();
    if (!Array.isArray(body) || body.length === 0 || !body.every(isPublicPlan)) return null;
    return body;
  } catch {
    return null;
  }
}

/** "Zeloo Mensal: R$ 49,90 por mês." */
export function planPriceLine(plan: PublicPlan): string {
  const price = Number(plan.price).toLocaleString('pt-BR', {
    style: 'currency',
    currency: plan.currency,
  });
  const per = plan.interval === 'annual' ? 'por ano' : 'por mês';
  return `${plan.name}: ${price} ${per}.`;
}
