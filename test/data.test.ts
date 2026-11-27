import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadData } from '../src/data/load.js';
import { generateFixtureSeries, loadMarket, SYMBOLS, tradingDays } from '../src/data/market.js';
import { generateStatement, variableSpendByMonth } from '../src/data/statement.js';
import { FIXTURE_SOURCE } from '../src/types.js';

/** A numeric leaf is sourced if it or one of its ancestors is an object with string `source` and `asOf`. */
function unsourcedNumbers(node: unknown, path = '$', covered = false): string[] {
  if (typeof node === 'number') return covered ? [] : [path];
  if (Array.isArray(node)) return node.flatMap((v, i) => unsourcedNumbers(v, `${path}[${i}]`, covered));
  if (node && typeof node === 'object') {
    const o = node as Record<string, unknown>;
    const here = covered || (typeof o.source === 'string' && typeof o.asOf === 'string');
    return Object.entries(o).flatMap(([k, v]) => unsourcedNumbers(v, `${path}.${k}`, here));
  }
  return [];
}

describe('data layer', () => {
  const data = loadData({ market: 'fixture' });

  it('every number in the data files is Sourced', () => {
    const files = [
      ...['avatar', 'prices', 'fx', 'brokers', 'portfolio', 'statement'].map((f) => `data/${f}.json`),
      ...readdirSync('data/market-snapshot').filter((f) => f !== '_meta.json').map((f) => `data/market-snapshot/${f}`),
    ];
    for (const f of files) {
      expect(unsourcedNumbers(JSON.parse(readFileSync(f, 'utf8'))), f).toEqual([]);
    }
    for (const s of SYMBOLS) expect(unsourcedNumbers(generateFixtureSeries(s))).toEqual([]);
  });

  it('no placeholders: prices are labelled synthetic, FX is the NBS middle rate of 26.11.2026', () => {
    expect(data.prices.products.chicken_breast!.price.source).toBe('Synthetic demo price (fictional client)');
    expect(data.fx.EUR).toMatchObject({ value: 117.6432, asOf: '2026-11-26' });
    expect(data.fx.USD).toMatchObject({ value: 107.3093, asOf: '2026-11-26' });
    expect(data.fx.USD.source).toMatch(/NBS zvanični srednji kurs 26\.11\.2026/);
    for (const f of ['avatar', 'prices', 'fx', 'brokers', 'portfolio', 'statement']) {
      expect(readFileSync(`data/${f}.json`, 'utf8'), f).not.toMatch(/PLACEHOLDER/);
    }
  });

  it('statement generator is deterministic for a seed and differs across seeds', () => {
    const a = generateStatement(data.avatar, data.prices, { seed: 42 });
    const b = generateStatement(data.avatar, data.prices, { seed: 42 });
    const c = generateStatement(data.avatar, data.prices, { seed: 7 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(c));
    // the committed file is the seed-42 output
    expect(JSON.parse(readFileSync('data/statement.json', 'utf8'))).toEqual(JSON.parse(JSON.stringify(a)));
  });

  it('months are uneven: variable spending differs by ≥15% between cheapest and most expensive month', () => {
    for (const seed of [42, 7, 1234]) {
      const st = generateStatement(data.avatar, data.prices, { seed });
      // compare like with like: the first 20 days of each month
      const m = Object.values(variableSpendByMonth(st, 20));
      expect(m).toHaveLength(3);
      expect((Math.max(...m) - Math.min(...m)) / Math.min(...m)).toBeGreaterThanOrEqual(0.15);
      const full = variableSpendByMonth(st);
      expect(full['2026-09']! / full['2026-10']! - 1).toBeGreaterThanOrEqual(0.15);
    }
  });

  it('statement transactions carry date, category, amount and priceSource; period is 3 months', () => {
    const st = data.statement;
    expect(st.period).toEqual({ from: '2026-09-01', to: '2026-11-20' });
    for (const t of st.transactions) {
      expect(t.date >= '2026-09-01' && t.date <= '2026-11-20').toBe(true);
      expect(t.amount.value).toBeGreaterThan(0);
      expect(t.priceSource.length).toBeGreaterThan(0);
    }
    const days = new Set(st.transactions.map((t) => t.date.slice(0, 7)));
    expect([...days].sort()).toEqual(['2026-09', '2026-10', '2026-11']);
  });

  it('market loader: fixture fallback is marked FIXTURE; snapshot has 12 symbols × 100 bars', () => {
    const fx = loadMarket('data', 'fixture');
    expect(fx.kind).toBe('fixture');
    expect(Object.keys(fx.series)).toHaveLength(12);
    expect(fx.series.KO!.source).toBe(FIXTURE_SOURCE);
    expect(fx.series.KO!.bars).toHaveLength(100);
    const snap = loadMarket('data', 'auto');
    expect(snap.kind).toBe('snapshot');
    for (const s of SYMBOLS) expect(snap.series[s]!.bars.length).toBe(100);
    expect(snap.series.AAPL!.source).toMatch(/Alpha Vantage/);
    // loader falls back to the fixture when no snapshot directory exists
    expect(loadMarket('test', 'auto').kind).toBe('fixture');
  });

  it('tradingDays skips weekends', () => {
    const d = tradingDays('2026-11-23', 3);
    expect(d).toEqual(['2026-11-19', '2026-11-20', '2026-11-23']);
  });

  it('loads 4 brokers and 3 demo positions', () => {
    expect(data.brokers.map((b) => b.id)).toEqual(['raiffeisen', 'ilirika', 'kapitalrs', 'xtb']);
    expect(data.portfolio).toHaveLength(3);
    expect(data.portfolio.every((p) => p.demo && p.buyPrice.source.startsWith('client input,'))).toBe(true);
  });
});
