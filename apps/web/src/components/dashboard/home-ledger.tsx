'use client';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

/**
 * Peças do Início no idioma "de extrato" das páginas públicas: rótulos mono em
 * caixa baixa (`nº 01 — assunto`), títulos com destaque em serifada itálica e
 * valores com centavos menores. Tudo sai dos tokens, então vale nos dois temas.
 */

/**
 * Título da seção, com a parte em destaque em itálico. Com `number` e
 * `eyebrow`, ganha o rótulo `nº 01 — assunto` em cima; sem eles, fica só o título.
 */
export function SectionHeading({
  id,
  number,
  eyebrow,
  title,
  emphasis,
  aside,
}: {
  id: string;
  number?: number;
  eyebrow?: string;
  title: string;
  emphasis: string;
  aside?: React.ReactNode;
}) {
  return (
    <div className="flex items-end justify-between gap-3">
      <div className="min-w-0">
        {number !== undefined && eyebrow && (
          <p className="font-mono text-xs lowercase tracking-wide text-muted-foreground">
            <span className="text-primary">nº {String(number).padStart(2, '0')}</span> — {eyebrow}
          </p>
        )}
        <h2
          id={id}
          className={cn('text-lg font-medium tracking-tight sm:text-xl', eyebrow && 'mt-1')}
        >
          {title} <em className="text-emphasis">{emphasis}</em>
        </h2>
      </div>
      {aside}
    </div>
  );
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Sobe do valor anterior (0 na primeira vez) até `target`; parado com
 * movimento reduzido. Com `enabled` falso não anima nem agenda quadros: antes,
 * todo `Amount` rodava a animação mesmo sem mostrá-la.
 */
function useCountUp(target: number, enabled: boolean, duration = 700) {
  const [value, setValue] = useState(() => (!enabled || prefersReducedMotion() ? target : 0));
  const from = useRef(value);

  useEffect(() => {
    if (!enabled || prefersReducedMotion()) {
      from.current = target;
      setValue(target);
      return;
    }
    const start = performance.now();
    const origin = from.current;
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const current = origin + (target - origin) * eased;
      from.current = current;
      setValue(current);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, enabled, duration]);

  return value;
}

const fullCurrency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

/** O número desenhado: "R$" e centavos menores, reais em destaque. */
function AmountDigits({ value, className }: { value: number; className?: string }) {
  const [reais, cents] = Math.abs(value).toFixed(2).split('.');
  return (
    <span aria-hidden className={cn('inline-flex items-baseline', className)}>
      <span className="mr-[0.2em] self-start pt-[0.18em] text-[0.42em] font-semibold text-muted-foreground">
        {value < 0 ? '−R$' : 'R$'}
      </span>
      {Number(reais).toLocaleString('pt-BR')}
      <span className="text-[0.5em] font-semibold text-muted-foreground">,{cents}</span>
    </span>
  );
}

/**
 * "R$ 21.750,86" com o "R$" e os centavos menores e mais claros: o olho lê
 * primeiro os reais. O valor animado é só visual; a leitura assistiva recebe
 * o valor final.
 *
 * Animado, o valor final fica invisível na mesma célula do grid e segura a
 * largura: o número que cresce não empurra o que está ao lado (era o CLS do
 * card de saldo, plano 019 item 1.5).
 */
export function Amount({
  value,
  animate = false,
  className,
}: {
  value: number;
  animate?: boolean;
  className?: string;
}) {
  const shown = useCountUp(value, animate);
  if (!animate) {
    return (
      <span className={cn('inline-flex items-baseline tabular-nums', className)}>
        <span className="sr-only">{fullCurrency.format(value)}</span>
        <AmountDigits value={value} />
      </span>
    );
  }
  return (
    <span className={cn('inline-grid tabular-nums', className)}>
      <span className="sr-only">{fullCurrency.format(value)}</span>
      <AmountDigits value={value} className="invisible col-start-1 row-start-1" />
      <AmountDigits value={shown} className="col-start-1 row-start-1" />
    </span>
  );
}

/**
 * Cabeçalho das telas do app: rótulo mono em cima (`lançamentos · novembro`),
 * título com a parte em destaque em itálico na cor da marca e as ações à direita.
 */
export function PageHeading({
  eyebrow,
  title,
  emphasis,
  description,
  actions,
}: {
  eyebrow: React.ReactNode;
  title: string;
  emphasis?: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <p className="font-mono text-xs lowercase tracking-wide text-muted-foreground">{eyebrow}</p>
        <h1 className="mt-1 text-2xl font-medium tracking-tight sm:text-3xl">
          {title}
          {emphasis && (
            <>
              {' '}
              <em className="text-emphasis">{emphasis}</em>
            </>
          )}
        </h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Linha de resumo: rótulo à esquerda e valor à direita (sem pontilhado, como no Início). */
export function LedgerRow({
  label,
  children,
  className,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex items-baseline gap-2', className)}>
      <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      <span className="min-w-4 flex-1" aria-hidden />
      <span className="shrink-0">{children}</span>
    </div>
  );
}
