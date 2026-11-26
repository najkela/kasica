import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mulberry32 } from '../runtime/rng.js';
import { FIXTURE_SOURCE } from '../types.js';

export const SYMBOLS = ['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSLA', 'JPM', 'V', 'KO', 'JNJ', 'XOM'] as const;
export type MarketSymbol = (typeof SYMBOLS)[number];

export type Bar = { date: string; open: number; high: number; low: number; close: number; volume: number };
/** One file per symbol; the series-level `source`/`asOf` covers every bar in it. */
export type MarketSeries = { symbol: string; source: string; asOf: string; bars: Bar[] };

/** Weekdays ending at `end`, oldest first. */
export function tradingDays(end: string, count: number): string[] {
  const out: string[] = [];
  const d = new Date(`${end}T00:00:00Z`);
  while (out.length < count) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) out.unshift(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out;
}

const FIXTURE_PARAMS: Record<MarketSymbol, { start: number; drift: number; vol: number }> = {
  AAPL: { start: 252, drift: -0.0012, vol: 0.013 },
  MSFT: { start: 520, drift: -0.0008, vol: 0.012 },
  NVDA: { start: 165, drift: 0.0022, vol: 0.024 },
  GOOGL: { start: 238, drift: 0.0014, vol: 0.016 },
  AMZN: { start: 236, drift: -0.0015, vol: 0.017 },
  META: { start: 690, drift: 0.0012, vol: 0.019 },
  TSLA: { start: 455, drift: -0.002, vol: 0.03 },
  JPM: { start: 305, drift: -0.0006, vol: 0.011 },
  V: { start: 350, drift: -0.0009, vol: 0.01 },
  KO: { start: 66, drift: 0.0011, vol: 0.008 },
  JNJ: { start: 178, drift: 0.0013, vol: 0.009 },
  XOM: { start: 112, drift: 0.0016, vol: 0.012 },
};

/** Deterministic fake series (100 trading days) used when no Alpha Vantage key/snapshot exists. */
export function generateFixtureSeries(symbol: MarketSymbol, end = '2026-11-20', seed = 2026): MarketSeries {
  const p = FIXTURE_PARAMS[symbol];
  const rand = mulberry32(seed + symbol.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7));
  let close = p.start;
  const bars: Bar[] = tradingDays(end, 100).map((date, i) => {
    // The last 30 days carry the drift so the indicator has a clear direction.
    const drift = i >= 70 ? p.drift * 2.2 : -p.drift * 0.6;
    const shock = (rand() + rand() + rand() - 1.5) * p.vol * 1.4;
    const open = close;
    close = Math.max(1, open * (1 + drift + shock));
    const high = Math.max(open, close) * (1 + rand() * p.vol * 0.5);
    const low = Math.min(open, close) * (1 - rand() * p.vol * 0.5);
    const r2 = (x: number) => Math.round(x * 100) / 100;
    return { date, open: r2(open), high: r2(high), low: r2(low), close: r2(close), volume: Math.round(5e6 + rand() * 2e7) };
  });
  return { symbol, source: FIXTURE_SOURCE, asOf: end, bars };
}

export type MarketPreference = 'auto' | 'snapshot' | 'fixture';

/** Snapshot (real Alpha Vantage data) when present, else the fixture. Never calls the network. */
export function loadMarket(root: string, pref: MarketPreference = 'auto'): { series: Record<string, MarketSeries>; kind: 'snapshot' | 'fixture' } {
  const snapDir = join(root, 'market-snapshot');
  const fixDir = join(root, 'market-snapshot-fixture');
  const hasSnapshot = SYMBOLS.every((s) => existsSync(join(snapDir, `${s}.json`)));
  const kind = pref === 'fixture' || (pref === 'auto' && !hasSnapshot) ? 'fixture' : 'snapshot';
  const dir = kind === 'snapshot' ? snapDir : fixDir;
  const series: Record<string, MarketSeries> = {};
  for (const s of SYMBOLS) {
    const file = join(dir, `${s}.json`);
    if (existsSync(file)) {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as MarketSeries;
      series[s] = { symbol: raw.symbol, source: raw.source, asOf: raw.asOf, bars: raw.bars };
    } else if (kind === 'fixture') {
      series[s] = generateFixtureSeries(s);
    }
  }
  return { series, kind };
}
