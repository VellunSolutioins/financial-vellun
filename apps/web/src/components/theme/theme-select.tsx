'use client';
import { useSyncExternalStore } from 'react';
import { applyPreference, readTheme, subscribeTheme, type PublicTheme } from '@/lib/public-theme';
import { DayNightSwitch } from './day-night-switch';

/** No servidor não há tema lido: nasce "claro" e corrige na hidratação. */
const serverTheme = (): PublicTheme => 'light';

function useResolvedTheme(): PublicTheme {
  return useSyncExternalStore(subscribeTheme, readTheme, serverTheme);
}

/**
 * Tema do app: o interruptor dia/noite mostra o tema em uso e, ao clicar,
 * troca para o outro nesta aba. Cada visita abre no tema do sistema.
 * `compact`: o interruptor menor (menu recolhido).
 */
export function ThemeSelect({
  compact = false,
  className,
}: {
  compact?: boolean;
  className?: string;
}) {
  const dark = useResolvedTheme() === 'dark';
  return (
    <DayNightSwitch
      dark={dark}
      onToggle={() => applyPreference(dark ? 'light' : 'dark')}
      size={compact ? 'sm' : 'md'}
      className={className}
    />
  );
}
