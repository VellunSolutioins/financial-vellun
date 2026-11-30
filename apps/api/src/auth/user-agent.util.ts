/** Aparelho de uma sessão, como a tela "Minha Conta" mostra. */
export interface DeviceSummary {
  /** `Chrome`, `Safari`, … ou `null` quando não dá para saber. */
  browser: string | null;
  /** `Windows`, `iPhone`, `Android`, … ou `null`. */
  os: string | null;
  /** Celular ou tablet (escolhe o ícone). */
  mobile: boolean;
}

/**
 * Ordem importa: Edge, Opera e Samsung Internet também dizem "Chrome", e o
 * Chrome também diz "Safari". Os mais específicos vêm antes.
 */
const BROWSERS: Array<[RegExp, string]> = [
  [/\bEdg(e|A|iOS)?\//, 'Edge'],
  [/\b(OPR|Opera)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(Chrome|CriOS)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*Safari\//, 'Safari'],
];

const SYSTEMS: Array<[RegExp, string]> = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
];

/**
 * Resume o `User-Agent` gravado na sessão. Só o necessário para a pessoa
 * reconhecer o aparelho ("Chrome no Windows"); o texto bruto não sai da API.
 */
export function describeUserAgent(userAgent: string | null | undefined): DeviceSummary {
  const ua = userAgent ?? '';
  const browser = BROWSERS.find(([pattern]) => pattern.test(ua))?.[1] ?? null;
  const os = SYSTEMS.find(([pattern]) => pattern.test(ua))?.[1] ?? null;
  return { browser, os, mobile: /\b(Mobi|iPhone|iPad|Android)\b/.test(ua) };
}
