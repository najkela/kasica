import { describe, expect, it } from 'vitest';
import { loadData } from '../src/data/load.js';
import { cheapestBroker, cheapestProtected, costsAtAllBrokers, custodyMonthly, exceedsCostLimit, tradeCost } from '../src/tools/brokers.js';
import { createKasica } from '../src/runtime/kasica.js';
import { isPlaceholderSource } from '../src/types.js';

const data = loadData({ market: 'fixture' });
const fx = data.fx; // USD 101.85, EUR 117.18 RSD (placeholders)
const usd = (value: number) => ({ value, source: 'test', asOf: '2026-11-20' });
const b = (id: string) => data.brokers.find((x) => x.id === id)!;
const EUR_IN_USD = 117.18 / 101.85;

describe('agent 3: trade cost per broker rule', () => {
  it('Raiffeisen mTrader: 0.35%, min 9 EUR, FX 0.5% — minimum applies to 1,000 USD', () => {
    const c = tradeCost(b('raiffeisen'), usd(1000), 'USD', fx);
    expect(c.commission.value).toBeCloseTo(9 * EUR_IN_USD, 2); // 10.35 > 3.50
    expect(c.fxFee.value).toBe(5);
    expect(c.cost.cost.value).toBeCloseTo(15.35, 2);
    expect(c.cost.costPct.value).toBeCloseTo(1.54, 2);
  });

  it('percentage applies above the minimum: Raiffeisen on 5,000 USD = 17.50 + 25.00', () => {
    const c = tradeCost(b('raiffeisen'), usd(5000), 'USD', fx);
    expect(c.commission.value).toBe(17.5);
    expect(c.cost.cost.value).toBe(42.5);
    expect(c.cost.costPct.value).toBe(0.85);
  });

  it('Ilirika on 100 USD: min 8 EUR + 0.4% FX → 9.60%', () => {
    const c = tradeCost(b('ilirika'), usd(100), 'USD', fx);
    expect(c.commission.value).toBeCloseTo(8 * EUR_IN_USD, 2); // 9.20
    expect(c.cost.cost.value).toBeCloseTo(9.6, 2);
    expect(c.cost.costPct.value).toBeCloseTo(9.6, 2);
  });

  it('Kapital RS on 500 USD: min 10 EUR (11.51) vs 0.25% (1.25) + 0.4% FX (2.00)', () => {
    const c = tradeCost(b('kapitalrs'), usd(500), 'USD', fx);
    expect(c.commission.value).toBeCloseTo(10 * EUR_IN_USD, 2);
    expect(c.cost.cost.value).toBeCloseTo(13.51, 2);
  });

  it('XTB: 0% commission, 0.5% FX', () => {
    const c = tradeCost(b('xtb'), usd(100), 'USD', fx);
    expect(c.commission.value).toBe(0);
    expect(c.cost.cost.value).toBe(0.5);
    expect(c.cost.costPct.value).toBe(0.5);
  });

  it('works in RSD too (minimum converted EUR → RSD)', () => {
    const c = tradeCost(b('ilirika'), { value: 10_000, source: 't', asOf: 'x' }, 'RSD', fx);
    expect(c.commission.value).toBeCloseTo(8 * 117.18, 2);
    expect(c.fxFee.value).toBe(40);
  });

  it('cheapest overall vs cheapest licensed + fund member', () => {
    expect(cheapestBroker(data.brokers, usd(500), 'USD', fx).brokerId).toBe('xtb');
    expect(cheapestProtected(data.brokers, usd(500), 'USD', fx)!.brokerId).toBe('ilirika');
    expect(costsAtAllBrokers(data.brokers, usd(500), 'USD', fx)).toHaveLength(4);
  });

  it('custody fee converted to USD; costs carry placeholder sources', () => {
    expect(custodyMonthly(b('raiffeisen'), 'USD', fx).value).toBeCloseTo(2 * EUR_IN_USD, 2);
    expect(isPlaceholderSource(tradeCost(b('xtb'), usd(100), 'USD', fx).cost.cost.source)).toBe(true);
  });

  it('3% rule', () => {
    expect(exceedsCostLimit(3)).toBe(false);
    expect(exceedsCostLimit(3.01)).toBe(true);
  });
});

describe('agent 3 in the runtime', () => {
  it('submits broker analysis with sample costs and computes the cheapest broker per sized candidate', async () => {
    const k = createKasica({ logDir: null, data });
    await k.requestReport();
    expect(k.state.brokerAnalysis).toHaveLength(4);
    expect(k.state.brokerAnalysis![0]!.sampleCosts.map((c) => c.tradeAmount.value)).toEqual([100, 500, 1000]);
    expect(k.state.brokerAnalysis!.find((x) => x.id === 'xtb')!.riskyTools.length).toBeGreaterThan(0);
    const sized = k.state.candidates.filter((c) => c.position);
    expect(k.state.candidateCosts.map((c) => c.symbol).sort()).toEqual(sized.map((c) => c.symbol).sort());
  });
});

