import type { Lang } from './types.js';

/** Formats a tool number for text without changing its value (sr: 1.234,5 · en: 1,234.5). */
export function fmt(n: number, lang: Lang, maxDecimals = 2): string {
  return n.toLocaleString(lang === 'sr' ? 'sr-Latn-RS' : 'en-US', { maximumFractionDigits: maxDecimals, useGrouping: true });
}

export const CATEGORY_LABEL: Record<string, { sr: string; en: string }> = {
  food: { sr: 'Hrana i suplementi', en: 'Food & supplements' },
  gym: { sr: 'Teretana', en: 'Gym' },
  comfort: { sr: 'Komfor', en: 'Comfort' },
  entertainment: { sr: 'Zabava', en: 'Entertainment' },
  transport: { sr: 'Prevoz', en: 'Transport' },
};

export function langOf(text: string): Lang {
  return /Language:\s*en/i.test(text) ? 'en' : 'sr';
}
