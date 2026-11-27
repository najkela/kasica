import { describe, expect, it } from 'vitest';
import { loadData } from '../src/data/load.js';
import { createKasica } from '../src/runtime/kasica.js';
import { allocation } from '../src/tools/allocation.js';
import { analyseAll, sizeCandidates } from '../src/tools/market.js';
import { FIXTURE_SOURCE } from '../src/types.js';
import { fixtureData } from './fixture-data.js';

const data = fixtureData();
const free = { value: 113_750, source: 'test', asOf: '2026-11-20' };

describe('agent 2 tools', () => {
  const cands = analyseAll(data.market);

  it('analyses all 12 symbols with validBars and the TradingView note', () => {
    expect(cands).toHaveLength(12);
    for (const c of cands) {
      expect(c.indicator.validBars).toBe(24);
      expect(c.indicator.note).toMatch(/TradingView/);
      expect(c.indicator.sig1.source).toContain(FIXTURE_SOURCE);
      expect(['green', 'red']).toContain(c.indicator.signal);
    }
    expect(cands.some((c) => c.indicator.signal === 'green')).toBe(true);
    expect(cands.some((c) => c.indicator.signal === 'red')).toBe(true);
  });

  it('default sizing (no budget yet): up to 3 greens, 500 USD each, whole shares', () => {
    const sized = sizeCandidates(cands, undefined, data.fx);
    const proposed = sized.filter((c) => c.status === 'proposed');
    expect(proposed.length).toBeGreaterThan(0);
    expect(proposed.length).toBeLessThanOrEqual(3);
    for (const c of proposed) {
      expect(c.indicator.signal).toBe('green');
      expect(c.position!.sizedFor).toBe('default');
      expect(c.position!.qty.value).toBe(Math.max(1, Math.floor(500 / c.lastClose.value)));
      expect(c.position!.amount.value).toBeCloseTo(c.position!.qty.value * c.lastClose.value, 2);
    }
    expect(sized.filter((c) => c.status === 'watch').every((c) => !c.position)).toBe(true);
  });

  it('resize to the free capital: allowance = 50% of free capital in USD ÷ positions', () => {
    const sized = sizeCandidates(cands, free, data.fx);
    const proposed = sized.filter((c) => c.status === 'proposed');
    const { perPosition, freeUsd } = allocation(free, data.fx, proposed.length);
    expect(freeUsd.value).toBeCloseTo(113_750 / 101.85, 2);
    expect(perPosition.value).toBeCloseTo((113_750 / 101.85) * 0.5 / proposed.length, 1);
    for (const c of proposed) {
      expect(c.position!.sizedFor).toBe('budget');
      expect(c.position!.qty.value).toBe(Math.max(1, Math.floor(perPosition.value / c.lastClose.value)));
    }
  });
});

describe('agent 2 in the runtime', () => {
  it('starts without the budget, then resizes on budget.ready and re-publishes candidates.ready', async () => {
    const k = createKasica({ logDir: null, data });
    const seen: { version: number; sized: boolean }[] = [];
    k.onEvent((e) => {
      if (e.type === 'candidates.ready') {
        const p = e.payload as { version: number; sizedForBudget: boolean };
        seen.push({ version: p.version, sized: p.sizedForBudget });
      }
    });
    await k.requestReport();
    // budget needs 8 tool calls, opportunities 2 → candidates are first published unsized, then resized,
    // then (fixture) re-proposed once after the broker check (negotiation, see crosschecks.test.ts)
    expect(seen).toEqual([
      { version: 1, sized: false },
      { version: 2, sized: true },
      { version: 3, sized: true },
    ]);
    expect(k.state.candidates.filter((c) => c.position).every((c) => c.position!.sizedFor === 'budget')).toBe(true);
    expect(k.state.candidates.find((c) => c.status === 'proposed')!.reasoning).toMatch(/Analiza podataka, ne investicioni savet/);
  });
});
