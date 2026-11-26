import type { MarketSeries } from '../data/market.js';
import type { Candidate, FxRates, IndicatorResult, Position, Sourced } from '../types.js';
import { allocation, DEFAULT_POSITION_USD, MAX_POSITIONS } from './allocation.js';
import { kasicaLast } from './indicator.js';
import { derived, round } from './sourcing.js';

const seriesSrc = (s: MarketSeries): Sourced<number> => ({ value: 0, source: s.source, asOf: s.asOf });

export const INDICATOR_NOTE =
  'Kasica indicator (EMA55/EMA76, Pine ta.ema with SMA seed) on 100 daily bars: EMA76 needs 76 bars, so only the last bars are valid. Values can differ slightly from TradingView, which uses a longer history.';

export function lastClose(s: MarketSeries): Sourced<number> {
  const b = s.bars[s.bars.length - 1]!;
  return { value: b.close, source: `${s.source} — close ${b.date}`, asOf: b.date };
}

/** % change from the last close on or before (last date − 30 calendar days) to the last close. */
export function change30dPct(s: MarketSeries): Sourced<number> {
  const last = s.bars[s.bars.length - 1]!;
  const cutoff = new Date(`${last.date}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - 30);
  const c = cutoff.toISOString().slice(0, 10);
  const base = [...s.bars].reverse().find((b) => b.date <= c) ?? s.bars[0]!;
  return derived(round((last.close / base.close - 1) * 100, 2), `close ${last.date} ÷ close ${base.date} − 1`, [seriesSrc(s)]);
}

/** Sample standard deviation of the last 20 daily returns, in % (not annualised). */
export function volatility20dPct(s: MarketSeries): Sourced<number> {
  const closes = s.bars.slice(-21).map((b) => b.close);
  const rets = closes.slice(1).map((c, i) => c / closes[i]! - 1);
  const mean = rets.reduce((a, r) => a + r, 0) / rets.length;
  const variance = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / (rets.length - 1);
  return derived(round(Math.sqrt(variance) * 100, 2), 'stdev of last 20 daily returns × 100', [seriesSrc(s)]);
}

export function indicator(s: MarketSeries): IndicatorResult | null {
  const k = kasicaLast(s.bars.map((b) => b.close));
  if (!k) return null;
  const src = [seriesSrc(s)];
  const d = (v: number, f: string) => derived(round(v, 4), f, src);
  return {
    fast: d(k.fast, 'EMA(close, 55)'),
    slow: d(k.slow, 'EMA(close, 76)'),
    macd: d(k.macd, 'fast − slow'),
    sig1: d(k.sig1, 'SMA(macd, 2) + fast, last bar'),
    sig1Prev: d(k.sig1Prev, 'SMA(macd, 2) + fast, previous bar'),
    signal: k.signal,
    validBars: k.validBars,
    note: INDICATOR_NOTE,
  };
}

/** Indicator + stats for one symbol, without sizing. */
export function analyseSymbol(s: MarketSeries): Candidate | null {
  const ind = indicator(s);
  if (!ind) return null;
  return {
    symbol: s.symbol,
    lastClose: lastClose(s),
    change30dPct: change30dPct(s),
    volatility20dPct: volatility20dPct(s),
    indicator: ind,
    status: 'watch',
    rejections: [],
    reasoning: '',
  };
}

export function analyseAll(market: Record<string, MarketSeries>): Candidate[] {
  return Object.values(market)
    .map(analyseSymbol)
    .filter((c): c is Candidate => c !== null);
}

function positionFor(price: Sourced<number>, allowance: Sourced<number>, sizedFor: Position['sizedFor']): Position {
  // Whole shares; at least one share (agent 1 rejects it if one share is more than the allowance).
  const qtyV = Math.max(1, Math.floor(allowance.value / price.value));
  const qty = derived(qtyV, 'max(1, floor(allowance ÷ last close))', [allowance, price]);
  const amount = derived(round(qtyV * price.value, 2), 'qty × last close', [qty, price]);
  return { qty, amount, currency: 'USD', sizedFor };
}

/**
 * Picks up to 3 green candidates (best 30-day change first) and sizes them:
 * with a budget → equal split of 50% of the free capital; without → default 500 USD each.
 */
export function sizeCandidates(cands: Candidate[], freeCapitalRsd: Sourced<number> | undefined, fx: FxRates): Candidate[] {
  const greens = cands
    .filter((c) => c.indicator.signal === 'green')
    .sort((a, b) => b.change30dPct.value - a.change30dPct.value)
    .slice(0, MAX_POSITIONS.value)
    .map((c) => c.symbol);
  const allowance = freeCapitalRsd ? allocation(freeCapitalRsd, fx, greens.length).perPosition : DEFAULT_POSITION_USD;
  return cands.map((c) => {
    const picked = greens.includes(c.symbol);
    return {
      ...c,
      status: picked ? 'proposed' : 'watch',
      position: picked ? positionFor(c.lastClose, allowance, freeCapitalRsd ? 'budget' : 'default') : undefined,
    };
  });
}
