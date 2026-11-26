import { describe, expect, it } from 'vitest';
import { loadData, type PortfolioEntry } from '../src/data/load.js';
import type { MarketSeries } from '../src/data/market.js';
import { createKasica } from '../src/runtime/kasica.js';
import { portfolioPL, positionPL } from '../src/tools/portfolio.js';
import type { FxRates } from '../src/types.js';

const fx: FxRates = {
  USD: { value: 100, source: 'test NBS', asOf: '2026-11-20' },
  EUR: { value: 125, source: 'test NBS', asOf: '2026-11-20' },
};
const series = (symbol: string, close: number): MarketSeries => ({
  symbol,
  source: 'test series',
  asOf: '2026-11-20',
  bars: [{ date: '2026-11-20', open: close, high: close, low: close, close, volume: 1 }],
});
const entry = (symbol: string, qty: number, buy: number): PortfolioEntry => ({
  symbol,
  demo: true,
  qty: { value: qty, source: 'client input, 2026-01-02', asOf: '2026-01-02' },
  buyPrice: { value: buy, source: 'client input, 2026-01-02', asOf: '2026-01-02' },
  buyDate: '2026-01-02',
});
const market = { AAPL: series('AAPL', 250), KO: series('KO', 60) };
const entries = [entry('AAPL', 4, 200), entry('KO', 10, 80)];

describe('agent 4: P/L', () => {
  it('per position in USD', () => {
    const p = positionPL(entries[0]!, market.AAPL, 'USD', fx);
    expect(p.costBasis.value).toBe(800);
    expect(p.value.value).toBe(1000);
    expect(p.pl.value).toBe(200);
    expect(p.plPct.value).toBe(25);
    const k = positionPL(entries[1]!, market.KO, 'USD', fx);
    expect(k.pl.value).toBe(-200);
    expect(k.plPct.value).toBe(-25);
  });

  it('total in USD: cost 1,600, value 1,600, P/L 0', () => {
    const t = portfolioPL(entries, market, 'USD', fx);
    expect([t.totalCost.value, t.totalValue.value, t.totalPl.value, t.totalPlPct.value]).toEqual([1600, 1600, 0, 0]);
  });

  it('in RSD (× 100 RSD/USD)', () => {
    const t = portfolioPL([entries[0]!], market, 'RSD', fx);
    expect(t.totalCost.value).toBe(80_000);
    expect(t.totalValue.value).toBe(100_000);
    expect(t.totalPl.value).toBe(20_000);
    expect(t.totalPlPct.value).toBe(25);
    expect(t.positions[0]!.lastClose.value).toBe(25_000);
    expect(t.totalPl.source).toContain('test NBS');
  });

  it('in EUR (USD → RSD → EUR: × 100 ÷ 125)', () => {
    const t = portfolioPL([entries[0]!], market, 'EUR', fx);
    expect(t.totalCost.value).toBe(640);
    expect(t.totalValue.value).toBe(800);
    expect(t.totalPl.value).toBe(160);
    expect(t.totalPlPct.value).toBe(25);
  });

  it('positions without market data are listed as unpriced, not valued', () => {
    const t = portfolioPL([...entries, entry('ZZZZ', 1, 10)], market, 'USD', fx);
    expect(t.positions).toHaveLength(2);
    expect(t.unpriced).toEqual(['ZZZZ']);
  });
});

describe('agent 4 in the runtime', () => {
  it('reports the demo portfolio in the client investment currency', async () => {
    const data = loadData({ market: 'fixture' });
    const k = createKasica({ logDir: null, data });
    k.state.settings.investCurrency = 'EUR';
    await k.requestReport();
    const p = k.state.portfolio!;
    expect(p.currency).toBe('EUR');
    expect(p.positions.map((x) => x.symbol)).toEqual(['AAPL', 'KO', 'MSFT']);
    expect(p.comment).toMatch(/demo podaci/);
  });
});
