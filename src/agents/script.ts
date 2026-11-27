/**
 * Serbian script handling for chat: questions in Cyrillic are transliterated to Latin before domain matching, and the
 * answer is written back in Cyrillic. Broker and company names, tickers, currency codes and URLs stay in Latin.
 */
import { SYMBOLS } from '../data/market.js';
import type { Lang } from '../types.js';

const CYR_TO_LAT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', ђ: 'đ', е: 'e', ж: 'ž', з: 'z', и: 'i', ј: 'j', к: 'k', л: 'l', љ: 'lj',
  м: 'm', н: 'n', њ: 'nj', о: 'o', п: 'p', р: 'r', с: 's', т: 't', ћ: 'ć', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'č',
  џ: 'dž', ш: 'š',
  А: 'A', Б: 'B', В: 'V', Г: 'G', Д: 'D', Ђ: 'Đ', Е: 'E', Ж: 'Ž', З: 'Z', И: 'I', Ј: 'J', К: 'K', Л: 'L', Љ: 'Lj',
  М: 'M', Н: 'N', Њ: 'Nj', О: 'O', П: 'P', Р: 'R', С: 'S', Т: 'T', Ћ: 'Ć', У: 'U', Ф: 'F', Х: 'H', Ц: 'C', Ч: 'Č',
  Џ: 'Dž', Ш: 'Š',
};

const LAT_TO_CYR: Record<string, string> = Object.fromEntries(
  Object.entries(CYR_TO_LAT).flatMap(([c, l]) => (l.length === 2 ? [[l, c], [l.toUpperCase(), c]] : [[l, c]])),
);

export function hasCyrillic(text: string): boolean {
  return /[Ѐ-ӿ]/.test(text);
}

export function toLatin(text: string): string {
  const chars = [...text];
  return chars
    .map((ch, i) => {
      const l = CYR_TO_LAT[ch] ?? ch;
      // Љ, Њ, Џ inside an all-caps word → LJ, NJ, DŽ
      const next = chars[i + 1] ?? '';
      return l.length === 2 && next && next !== next.toLowerCase() ? l.toUpperCase() : l;
    })
    .join('');
}

/** Names that stay in Latin script inside a Cyrillic answer (longest first). */
const KEEP_LATIN = [
  'Raiffeisen banka a.d. Beograd', 'Ilirika Investments a.d. Beograd', 'Kapital RS Inc. a.d. Beograd', 'XTB International',
  'Raiffeisen', 'Ilirika', 'ILIRIKA', 'Kapital RS', 'XTB', 'Fortrade', 'mTrader', 'Alpha Vantage', 'TradingView',
].sort((a, b) => b.length - a.length);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Protected spans: URLs, known names, and all-caps tokens (tickers, currencies, P/L, EMA55, NBS…). */
const PROTECT = new RegExp(
  [
    String.raw`https?://\S+`,
    ...KEEP_LATIN.map(escapeRe),
    // tickers (incl. the one-letter V), then any all-caps token: currencies, P/L, EMA55, NBS…
    String.raw`\b(?:${SYMBOLS.join('|')})\b(?![a-zčćžšđ])`,
    String.raw`\b(?:[A-Z][A-Z0-9]+|[A-Z]/[A-Z])\b`,
  ].join('|'),
  'g',
);

function latinWordToCyrillic(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const two = s.slice(i, i + 2);
    const pair = LAT_TO_CYR[two] ?? LAT_TO_CYR[two[0] + (two[1] ?? '').toLowerCase()];
    if (two.length === 2 && pair && /^(lj|nj|dž)$/i.test(two)) {
      out += pair;
      i++;
      continue;
    }
    out += LAT_TO_CYR[s[i]!] ?? s[i];
  }
  return out;
}

/** Serbian Latin → Cyrillic, leaving protected spans (names, tickers, currencies, URLs) in Latin. */
export function toCyrillic(text: string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(PROTECT)) {
    out += latinWordToCyrillic(text.slice(last, m.index));
    out += m[0];
    last = m.index! + m[0].length;
  }
  return out + latinWordToCyrillic(text.slice(last));
}

const EN_WORDS = new Set(['what', 'how', 'much', 'many', 'my', 'is', 'the', 'can', 'which', 'should', 'where', 'why', 'do', 'does', 'am', 'i', 'me', 'you', 'are', 'at', 'of', 'for', 'and', 'cost', 'costs', 'spend', 'save', 'buy', 'stocks', 'stock', 'broker', 'cheapest', 'month', 'portfolio', 'doing', 'it', 'this', 'other', 'about', 'tell', 'hello', 'hi', 'thanks', 'if', 'have', 'left', 'with', 'a', 'an', 'to', 'in', 'on', 'there']);
const SR_WORDS = new Set(['je', 'da', 'li', 'koliko', 'mogu', 'sam', 'mi', 'moj', 'moja', 'moje', 'sta', 'šta', 'kod', 'za', 'u', 'na', 'se', 'kako', 'koji', 'koja', 'koje', 'ima', 'imam', 'kada', 'zašto', 'zasto', 'drugog', 'drugi', 'a', 'i', 'ovog', 'meseca', 'mesec', 'ste', 'su', 'od', 'do', 'zdravo', 'hvala', 'nešto', 'nesto']);

/** Language and script of a chat question; falls back to the app setting when the text is ambiguous. */
export function detectQuestionLang(question: string, fallback: Lang): { lang: Lang; cyrillic: boolean } {
  if (hasCyrillic(question)) return { lang: 'sr', cyrillic: true };
  if (/[čćžšđ]/i.test(question)) return { lang: 'sr', cyrillic: false };
  const words = question.toLowerCase().match(/[a-z']+/g) ?? [];
  const en = words.filter((w) => EN_WORDS.has(w) && !SR_WORDS.has(w)).length;
  const sr = words.filter((w) => SR_WORDS.has(w) && !EN_WORDS.has(w)).length;
  if (en >= 2 && sr === 0) return { lang: 'en', cyrillic: false };
  if (sr >= 1 && en === 0) return { lang: 'sr', cyrillic: false };
  return { lang: fallback, cyrillic: false };
}
