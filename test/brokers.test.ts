import { describe, expect, it } from 'vitest';
import { loadData } from '../src/data/load.js';
import { cheapestBroker, cheapestLicensed, costsAtAllBrokers, exceedsCostLimit, hasPublishedFees, tradeCost } from '../src/tools/brokers.js';
import { createKasica } from '../src/runtime/kasica.js';
import { fixtureData } from './fixture-data.js';

const data = loadData({ market: 'fixture' });
const fx = data.fx; // NBS middle rate 26.11.2026: USD 107.3093, EUR 117.6432 RSD
const usd = (value: number) => ({ value, source: 'test', asOf: '2026-11-20' });
const b = (id: string) => data.brokers.find((x) => x.id === id)!;
const EUR_IN_USD = 117.6432 / 107.3093;

describe('agent 3: trade cost from published tariffs', () => {
  it('Raiffeisen (tariff from 14.07.2026, US market): 0.50%, min 10 EUR; FX fee not published → commission only', () => {
    const c = tradeCost(b('raiffeisen'), usd(1000), 'USD', fx)!;
    expect(c.commission.value).toBeCloseTo(10 * EUR_IN_USD, 2); // 10.96 > 5.00
    expect(c.fxFee.value).toBeNull();
    expect(c.cost.fxFeeNotPublished).toBe(true);
    expect(c.cost.cost.value).toBeCloseTo(10.96, 2);
    expect(c.cost.costPct.value).toBeCloseTo(1.1, 2);
    expect(c.cost.cost.source).toMatch(/FX conversion fee is not published/);
  });

  it('percentage applies above the minimum: Raiffeisen on 5,000 USD = 25.00', () => {
    const c = tradeCost(b('raiffeisen'), usd(5000), 'USD', fx)!;
    expect(c.commission.value).toBe(25);
    expect(c.cost.costPct.value).toBe(0.5);
  });

  it('XTB: commission free up to 100,000 EUR monthly turnover, FX conversion 0.5%', () => {
    const c = tradeCost(b('xtb'), usd(100), 'USD', fx)!;
    expect(c.commission.value).toBe(0);
    expect(c.commission.source).toMatch(/free up to 100000 EUR/);
    expect(c.cost.cost.value).toBe(0.5);
    expect(c.cost.costPct.value).toBe(0.5);
    expect(c.cost.fxFeeNotPublished).toBeUndefined();
  });

  it('XTB above the free turnover: 0.2% (min 10 EUR) + 0.5% FX on 200,000 USD', () => {
    const c = tradeCost(b('xtb'), usd(200_000), 'USD', fx)!;
    expect(c.commission.value).toBe(400);
    expect(c.cost.cost.value).toBe(1400);
    expect(c.cost.costPct.value).toBe(0.7);
  });

  it('works in RSD too (minimum converted EUR → RSD at the NBS rate)', () => {
    const c = tradeCost(b('raiffeisen'), { value: 10_000, source: 't', asOf: 'x' }, 'RSD', fx)!;
    expect(c.commission.value).toBeCloseTo(10 * 117.6432, 2);
  });

  it('no cost for Ilirika (only maximum fees published) or Kapital RS (does not offer share buying)', () => {
    expect(hasPublishedFees(b('ilirika'))).toBe(false);
    expect(hasPublishedFees(b('kapitalrs'))).toBe(false);
    expect(tradeCost(b('ilirika'), usd(500), 'USD', fx)).toBeUndefined();
    expect(tradeCost(b('kapitalrs'), usd(500), 'USD', fx)).toBeUndefined();
    expect(costsAtAllBrokers(data.brokers, usd(500), 'USD', fx).map((c) => c.brokerId).sort()).toEqual(['raiffeisen', 'xtb']);
  });

  it('a fee the source does not publish is null, never 0 or an estimate', () => {
    expect(b('ilirika').commission.percent.value).toBeNull();
    expect(b('ilirika').maxCommission!.percent.value).toBe(6);
    expect(b('raiffeisen').fxConversionPct.value).toBeNull();
    expect(b('kapitalrs').custodyAnnualPct.value).toBeNull();
    expect(b('kapitalrs').offersShareTrading.value).toBe(false);
    expect(b('raiffeisen').custodyAnnualPct).toMatchObject({ value: 0.5, plusVat: true });
    for (const x of data.brokers) expect(x.commission.percent.source).not.toMatch(/PLACEHOLDER/);
  });

  it('cheapest overall (XTB, not licensed in Serbia) vs cheapest licensed with a verified tariff (Raiffeisen)', () => {
    const best = cheapestBroker(data.brokers, usd(500), 'USD', fx)!;
    expect(best.brokerId).toBe('xtb');
    expect(best.licensedInSerbia).toBe(false);
    expect(cheapestLicensed(data.brokers, usd(500), 'USD', fx)!.brokerId).toBe('raiffeisen');
  });

  it('3% rule', () => {
    expect(exceedsCostLimit(3)).toBe(false);
    expect(exceedsCostLimit(3.01)).toBe(true);
  });
});

describe('agent 3 in the runtime', () => {
  it('submits broker analysis with sample costs and computes the cheapest broker per sized candidate', async () => {
    const k = createKasica({ logDir: null, data: fixtureData() });
    await k.requestReport();
    expect(k.state.brokerAnalysis).toHaveLength(4);
    const rb = k.state.brokerAnalysis!.find((x) => x.id === 'raiffeisen')!;
    expect(rb.sampleCosts.map((c) => c.tradeAmount.value)).toEqual([100, 500, 1000]);
    expect(k.state.brokerAnalysis!.find((x) => x.id === 'ilirika')!.sampleCosts).toEqual([]);
    expect(k.state.brokerAnalysis!.find((x) => x.id === 'xtb')!.riskyTools.length).toBeGreaterThan(0);
    const sized = k.state.candidates.filter((c) => c.position);
    expect(k.state.candidateCosts.map((c) => c.symbol).sort()).toEqual(sized.map((c) => c.symbol).sort());
    // The decision uses only brokers licensed in Serbia; XTB (cheaper, not licensed) is a labelled reference only.
    for (const cc of k.state.candidateCosts) {
      expect(cc.brokerId).toBe('raiffeisen');
      expect(cc.licensedInSerbia).toBe(true);
      expect(cc.unlicensedReference?.brokerId).toBe('xtb');
    }
    const card = k.state.report!.cards.find((c) => c.id === 'broker')!;
    expect(card.headline).not.toMatch(/XTB/);
    expect(card.details.some((d) => /XTB — bez dozvole u Srbiji, samo za poređenje \(ne ulazi u odluku\)/.test(d.label))).toBe(true);
  });
});

