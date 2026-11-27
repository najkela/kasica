import type { Lang } from './api';

/**
 * Short, human source labels in the interface language ("Raiffeisen tarifa · 14.07.2026.").
 * The full derivation chain (formula + root data sources) stays available on click.
 */
type Rule = [RegExp, { sr: string; en: string }];

const RULES: Rule[] = [
  [/^Not published in the source/, { sr: 'Nije objavljeno u izvoru', en: 'Not published in the source' }],
  [/Synthetic statement/, { sr: 'Izvod (sintetički)', en: 'Statement (synthetic)' }],
  [/Synthetic demo avatar/, { sr: 'Demo klijent (sintetički)', en: 'Demo client (synthetic)' }],
  [/Synthetic demo price/, { sr: 'Sintetička cena', en: 'Synthetic price' }],
  [/Alpha Vantage/, { sr: 'Alpha Vantage, tržišni snimak', en: 'Alpha Vantage market snapshot' }],
  [/FIXTURE/, { sr: 'Generisani tržišni podaci', en: 'Generated market data' }],
  [/test FX rate/, { sr: 'Test kurs', en: 'Test rate' }],
  [/NBS/, { sr: 'NBS srednji kurs', en: 'NBS middle rate' }],
  [/Raiffeisen banka, Tarifa/, { sr: 'Raiffeisen tarifa', en: 'Raiffeisen tariff' }],
  [/ILIRIKA|ilirika\.rs/, { sr: 'Ilirika tarifa', en: 'Ilirika tariff' }],
  [/Kapital RS/, { sr: 'Kapital RS, Regulativa', en: 'Kapital RS, regulation page' }],
  [/XTB International/, { sr: 'XTB, xtb.com', en: 'XTB, xtb.com' }],
  [/Team research brief/, { sr: 'Tim (nije nezavisno provereno)', en: 'Team brief (not independently verified)' }],
  [/^client input/, { sr: 'Unos klijenta', en: 'Client input' }],
  [/^client question/, { sr: 'Iz pitanja klijenta', en: 'From the client’s question' }],
  [/^Kasica rule/, { sr: 'Kasica pravilo', en: 'Kasica rule' }],
  [/^Kasica sample trade size/, { sr: 'Primer iznosa', en: 'Sample amount' }],
  [/^requested trade amount/, { sr: 'Traženi iznos', en: 'Requested amount' }],
  [/^calendar/, { sr: 'Kalendar', en: 'Calendar' }],
  [/statement\.json/, { sr: 'Izvod (sintetički)', en: 'Statement (synthetic)' }],
  [/avatar\.json/, { sr: 'Demo klijent (sintetički)', en: 'Demo client (synthetic)' }],
];

function label(raw: string, lang: Lang): string {
  for (const [re, l] of RULES) if (re.test(raw)) return l[lang];
  return raw.length > 40 ? `${raw.slice(0, 39)}…` : raw;
}

export type SourceView = { short: string; date: string; formula?: string; roots: string[] };

/** Split a sourced string into a short label, a localized date and (for calculations) the formula and root data. */
export function describeSource(source: string, asOf: string | undefined, lang: Lang): SourceView {
  const date = asOf && /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? (lang === 'sr' ? `${asOf.slice(8, 10)}.${asOf.slice(5, 7)}.${asOf.slice(0, 4)}.` : asOf) : asOf ?? '';
  const calc = /^Kasica calc: (.*?); data: (.*)$/.exec(source);
  if (calc) {
    const roots = calc[2]!.split(' | ');
    const names = [...new Set(roots.map((r) => label(r, lang)))];
    return { short: `${lang === 'sr' ? 'Kasica obračun' : 'Kasica calculation'} · ${names.join(', ')}`, date, formula: calc[1], roots };
  }
  return { short: label(source, lang), date, roots: [source] };
}
