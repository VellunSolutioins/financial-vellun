'use client';
import { useEffect, useState, type CSSProperties } from 'react';
import { cn } from '@/lib/utils';
import styles from './day-night-switch.module.css';

/**
 * Interruptor de tema dia/noite: sol sobre o céu com nuvens (claro) e lua
 * sobre o céu estrelado (escuro), com a transição animada em CSS. É um
 * `switch` acessível: o rótulo é "Tema escuro" e `aria-checked` diz se está
 * ligado. Desenho e animação em `day-night-switch.module.css`.
 */

/** Tamanhos em unidades da altura do trilho, para valer nos dois tamanhos. */
const h = (factor: number) => `calc(var(--h) * ${factor})`;

const CLOUDS_BACK = [
  { left: '60%', top: '22%', size: 0.8 },
  { left: '76%', top: '8%', size: 0.95 },
  { left: '92%', top: '0%', size: 0.95 },
];
const CLOUDS_FRONT = [
  { left: '54%', top: '60%', size: 0.75 },
  { left: '66%', top: '42%', size: 0.85 },
  { left: '80%', top: '30%', size: 0.95 },
  { left: '94%', top: '22%', size: 0.95 },
];
const STARS = [
  { left: '10%', top: '26%', size: '2px' },
  { left: '20%', top: '62%', size: '1.5px' },
  { left: '28%', top: '24%', size: h(0.18), sparkle: true },
  { left: '38%', top: '68%', size: '2px' },
  { left: '7%', top: '66%', size: h(0.14), sparkle: true },
  { left: '44%', top: '30%', size: '1.5px' },
  { left: '16%', top: '44%', size: '1px' },
];
const CRATERS = [
  { left: '22%', top: '18%', size: '28%' },
  { left: '56%', top: '52%', size: '22%' },
  { left: '28%', top: '62%', size: '14%' },
];

export function DayNightSwitch({
  dark,
  onToggle,
  size = 'md',
  className,
}: {
  dark: boolean;
  onToggle: () => void;
  size?: 'md' | 'sm';
  className?: string;
}) {
  // Sem animação até a página assentar: na hidratação o estado pode passar de
  // "claro" (servidor) para o tema real, e isso não é uma troca da pessoa.
  const [live, setLive] = useState(false);
  useEffect(() => {
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setLive(true));
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, []);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label="Tema escuro"
      title={dark ? 'Tema escuro (clique para o claro)' : 'Tema claro (clique para o escuro)'}
      onClick={onToggle}
      data-dark={dark ? '' : undefined}
      data-live={live ? '' : undefined}
      // Fora do "sem transição" da troca de tema (globals.css): a animação é dele.
      data-theme-switch=""
      className={cn(styles.switch, size === 'sm' && styles.sm, className)}
    >
      <span aria-hidden className={cn(styles.layer, styles.day)} />
      <span aria-hidden className={cn(styles.layer, styles.night)} />

      <span aria-hidden className={styles.layer}>
        {STARS.map((s, i) => (
          <span
            key={i}
            className={cn(styles.star, s.sparkle && styles.sparkle)}
            style={
              {
                left: s.left,
                top: s.top,
                '--s': s.size,
                '--d': `${i * 45}ms`,
              } as CSSProperties
            }
          />
        ))}
      </span>

      <span aria-hidden className={cn(styles.layer, styles.clouds)}>
        {CLOUDS_BACK.map((c, i) => (
          <span
            key={`b${i}`}
            className={cn(styles.cloud, styles.cloudBack)}
            style={{ left: c.left, top: c.top, width: h(c.size), height: h(c.size) }}
          />
        ))}
        {CLOUDS_FRONT.map((c, i) => (
          <span
            key={`f${i}`}
            className={styles.cloud}
            style={{ left: c.left, top: c.top, width: h(c.size), height: h(c.size) }}
          />
        ))}
      </span>

      <span aria-hidden className={styles.knob}>
        {['150%', '210%', '270%'].map((r) => (
          <span key={r} className={styles.ring} style={{ '--r': r } as CSSProperties} />
        ))}
        <span className={cn(styles.orb, styles.sun)} />
        <span className={cn(styles.orb, styles.moon)}>
          {CRATERS.map((c, i) => (
            <span
              key={i}
              className={styles.crater}
              style={{ left: c.left, top: c.top, width: c.size, height: c.size }}
            />
          ))}
        </span>
      </span>
    </button>
  );
}
