'use client';
import { useSyncExternalStore } from 'react';
import { applyTheme, readTheme, subscribeTheme, type PublicTheme } from '@/lib/public-theme';
import { DayNightSwitch } from '@/components/theme/day-night-switch';
import { cn } from '@/lib/utils';

/** No servidor não há tema escolhido: o botão nasce como "claro" e corrige na hidratação. */
const serverTheme = (): PublicTheme => 'light';

export function usePublicTheme(): PublicTheme {
  return useSyncExternalStore(subscribeTheme, readTheme, serverTheme);
}

/** Alterna entre claro e escuro com o interruptor dia/noite. */
export function ThemeToggle({ className }: { className?: string }) {
  const theme = usePublicTheme();
  const dark = theme === 'dark';
  return (
    <span className={cn('inline-flex items-center', className)}>
      <DayNightSwitch dark={dark} onToggle={() => applyTheme(dark ? 'light' : 'dark')} />
    </span>
  );
}
