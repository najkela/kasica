/**
 * Port of docs/kasica-indicator.pine (Pine v6):
 *   fast = ta.ema(close, 55); slow = ta.ema(close, 76); macd = fast - slow; sig1 = ta.sma(macd, 2) + fast
 *   lineColor = sig1[1] > sig1[0] ? red : lime
 */

export type Series = (number | null)[];

/** Pine `ta.sma`: null until `len` non-null values are available in the window. */
export function sma(src: Series, len: number): Series {
  return src.map((_, i) => {
    if (i < len - 1) return null;
    let s = 0;
    for (let j = i - len + 1; j <= i; j++) {
      const v = src[j];
      if (v === null || v === undefined) return null;
      s += v;
    }
    return s / len;
  });
}

/**
 * Pine `ta.ema`: alpha = 2/(len+1), seeded with the SMA of the first `len` values, null before that.
 * (Pine: `sum := na(sum[1]) ? ta.sma(src, length) : alpha * src + (1 - alpha) * nz(sum[1])`.)
 */
export function ema(src: number[], len: number): Series {
  const alpha = 2 / (len + 1);
  const seed = sma(src, len);
  const out: Series = [];
  let prev: number | null = null;
  for (let i = 0; i < src.length; i++) {
    if (prev === null) prev = seed[i] ?? null;
    else prev = alpha * src[i]! + (1 - alpha) * prev;
    out.push(prev);
  }
  return out;
}

export type KasicaLengths = { fast: number; slow: number; signal: number };
export const KASICA_LENGTHS: KasicaLengths = { fast: 55, slow: 76, signal: 2 };

export type KasicaSeries = { fast: Series; slow: Series; macd: Series; sig1: Series };

export function kasicaSeries(close: number[], lengths: KasicaLengths = KASICA_LENGTHS): KasicaSeries {
  const fast = ema(close, lengths.fast);
  const slow = ema(close, lengths.slow);
  const macd = fast.map((f, i) => (f === null || slow[i] === null ? null : f - slow[i]!));
  const avg = sma(macd, lengths.signal);
  const sig1 = avg.map((a, i) => (a === null || fast[i] === null ? null : a + fast[i]!));
  return { fast, slow, macd, sig1 };
}

export type KasicaLast = {
  fast: number;
  slow: number;
  macd: number;
  sig1: number;
  sig1Prev: number;
  /** Pine colours the line red when sig1[1] > sig1[0], otherwise lime (green). */
  signal: 'green' | 'red';
  /** Number of bars with a valid sig1. */
  validBars: number;
};

/** Values on the last bar, or null when fewer than two sig1 values exist. */
export function kasicaLast(close: number[], lengths: KasicaLengths = KASICA_LENGTHS): KasicaLast | null {
  const s = kasicaSeries(close, lengths);
  const n = close.length;
  const sig1 = s.sig1[n - 1];
  const sig1Prev = s.sig1[n - 2];
  if (sig1 === null || sig1 === undefined || sig1Prev === null || sig1Prev === undefined) return null;
  return {
    fast: s.fast[n - 1]!,
    slow: s.slow[n - 1]!,
    macd: s.macd[n - 1]!,
    sig1,
    sig1Prev,
    signal: sig1Prev > sig1 ? 'red' : 'green',
    validBars: s.sig1.filter((v) => v !== null).length,
  };
}
