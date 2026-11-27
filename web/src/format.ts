import type { Lang } from './api';

export const locale = (lang: Lang) => (lang === 'sr' ? 'sr-Latn-RS' : 'en-US');

export function fmtNum(v: number, lang: Lang, maxDigits = 2): string {
  return v.toLocaleString(locale(lang), { maximumFractionDigits: maxDigits });
}

/** Generated market data (only when the Alpha Vantage snapshot is missing). */
export const isPlaceholder = (source?: string) => !!source && /FIXTURE/.test(source);
