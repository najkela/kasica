/**
 * Number check for model-written text: every number in a sentence must be (a rounding of) a number that code
 * produced from sourced data. Sentences with any other number are removed and logged.
 */

/** Method parameters that appear in explanations (indicator windows, rule thresholds). Each is stated in a source. */
export const METHOD_CONSTANTS = [2, 20, 30, 50, 55, 76, 100];

/** Collects numeric leaves (and |x|), plus array lengths (counts computed by code). */
export function collectNumbers(node: unknown, into: Set<number> = new Set()): Set<number> {
  if (typeof node === 'string' && /^-?\d+(\.\d+)?$/.test(node.trim())) {
    const v = Number(node);
    into.add(v);
    into.add(Math.abs(v));
    return into;
  }
  if (typeof node === 'number' && Number.isFinite(node)) {
    into.add(node);
    into.add(Math.abs(node));
  } else if (Array.isArray(node)) {
    into.add(node.length);
    for (const v of node) collectNumbers(v, into);
  } else if (node && typeof node === 'object') {
    for (const v of Object.values(node)) collectNumbers(v, into);
  }
  return into;
}

/** Numbers that appear in free text (the client's question), e.g. "if I invest 300 USD". */
export function numbersInText(text: string): number[] {
  return tokens(text).flatMap((t) => t.readings);
}

type Token = { raw: string; readings: number[]; decimals: number[] };

function readings(raw: string): { values: number[]; decimals: number[] } {
  const values: number[] = [];
  const decimals: number[] = [];
  const push = (s: string) => {
    const v = Number(s);
    if (!Number.isFinite(v)) return;
    values.push(v);
    decimals.push(s.includes('.') ? s.split('.')[1]!.length : 0);
  };
  const dots = (raw.match(/\./g) ?? []).length;
  const commas = (raw.match(/,/g) ?? []).length;
  // sr: 1.234,5 · en: 1,234.5 · plain 31.8 / 31,8 — accept every plausible reading
  push(raw.replace(/\./g, '').replace(',', '.')); // dot = group, comma = decimal
  push(raw.replace(/,/g, '')); // comma = group, dot = decimal
  if (dots + commas === 1) push(raw.replace(',', '.'));
  return { values, decimals };
}

/** Non-ASCII decimal digits (after NFKC) are never accepted — a sentence containing one is removed. */
const FOREIGN_DIGIT = /(?![0-9])\p{Nd}/u;

function tokens(text: string): Token[] {
  const clean = text
    .normalize('NFKC') // full-width digits → ASCII
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ') // ISO dates
    .replace(/\b\d{1,2}\.\d{1,2}\.\d{4}\.?/g, ' ') // dd.mm.yyyy
    .replace(/\b(EMA|SMA)(55|76|2)\b/g, '$1'); // indicator names
  const out: Token[] = [];
  if (FOREIGN_DIGIT.test(clean)) out.push({ raw: '(non-ASCII digits)', readings: [], decimals: [] });
  // Digits glued to letters (RSD98765, x98765) count too; space-grouped thousands ("12 500") are one number.
  const re = /\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?![\d.,])|\d+(?:[.,]\d+)*/gu;
  for (const m of clean.matchAll(re)) {
    const raw = m[0].replace(/[.,]$/, '').replace(/[ \u00a0\u202f]/g, '');
    const r = readings(raw);
    out.push({ raw, readings: r.values, decimals: r.decimals });
  }
  return out;
}

/** A token is backed if one of its readings is an allowed number, or that number rounded to the token's decimals. */
function backed(t: Token, allowed: number[]): boolean {
  return t.readings.some((v, i) => {
    const tol = 0.5 * 10 ** -(t.decimals[i] ?? 0) + 1e-9;
    return allowed.some((a) => Math.abs(Math.abs(a) - v) <= tol);
  });
}

export type TextCheck = { text: string; removed: { sentence: string; numbers: string[] }[] };

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])(?<!\ba\.d\.)\s+(?=[\p{Lu}\d"„(⚠])/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function checkText(text: string, allowedSet: Set<number>): TextCheck {
  const allowed = [...allowedSet, ...METHOD_CONSTANTS];
  const kept: string[] = [];
  const removed: TextCheck['removed'] = [];
  for (const sentence of splitSentences(text)) {
    const bad = tokens(sentence).filter((t) => !backed(t, allowed)).map((t) => t.raw);
    if (bad.length) removed.push({ sentence, numbers: bad });
    else kept.push(sentence);
  }
  return { text: kept.join(' '), removed };
}

/** Log line for a removed sentence, with the unverified numbers blanked out so they are never displayed. */
export function redacted(x: { sentence: string; numbers: string[] }, where?: string): string {
  let sentence = x.sentence;
  for (const n of x.numbers) sentence = sentence.split(n).join('▇');
  return `${where ? `${where}: ` : ''}"${sentence}" — ${x.numbers.length} unverified number(s) removed`;
}
