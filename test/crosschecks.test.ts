import { describe, expect, it } from 'vitest';
import { loadData } from '../src/data/load.js';
import { createKasica } from '../src/runtime/kasica.js';
import { fixtureData } from './fixture-data.js';

describe('cross-checks (integration)', () => {
  it('agent 1 rejects one candidate for money, agent 3 one for cost; agent 5 applies both', async () => {
    const base = fixtureData();
    // Only the Serbia-licensed brokers (minimum commissions of 8–10 EUR) → small positions cost > 3%.
    const data = { ...base, brokers: base.brokers.filter((b) => b.id !== 'xtb') };
    const k = createKasica({ logDir: null, data });
    const events: { type: string; payload: any }[] = [];
    k.onEvent((e) => events.push({ type: e.type, payload: e.payload }));
    const report = await k.requestReport();

    // Fixture: top-3 greens NVDA (177.24), GOOGL (255.28), JNJ (184.62); allowance = 113,750 RSD ÷ 101.85 × 50% ÷ 3 ≈ 186.16 USD.
    const byBudget = k.state.rejections.filter((r) => r.by === 'budget').map((r) => r.symbol);
    const byBrokers = k.state.rejections.filter((r) => r.by === 'brokers').map((r) => r.symbol);
    expect(byBudget).toEqual(['GOOGL']); // one share 255.28 > 186.16 allowance
    expect(byBrokers).toContain('NVDA'); // 177.24 position: Ilirika 9.20 + 0.71 = 5.59% > 3%
    expect(byBudget).not.toContain('NVDA');

    const status = Object.fromEntries(k.state.candidates.map((c) => [c.symbol, c.status]));
    expect(status.GOOGL).toBe('rejected');
    expect(status.NVDA).toBe('rejected');
    const nvda = k.state.candidates.find((c) => c.symbol === 'NVDA')!;
    expect(nvda.rejections[0]!.reason).toMatch(/3% limit/);
    const googl = k.state.candidates.find((c) => c.symbol === 'GOOGL')!;
    expect(googl.rejections.some((r) => r.by === 'budget' && /free capital/.test(r.reason))).toBe(true);

    // The verdicts travelled as events from the two checking agents, and only the latest candidate version counts.
    const rej = events.filter((e) => e.type === 'candidate.rejected');
    expect(rej.some((e) => e.payload.by === 'budget')).toBe(true);
    expect(rej.some((e) => e.payload.by === 'brokers')).toBe(true);
    expect(k.state.rejections.every((r) => r.version === k.state.candidatesVersion)).toBe(true);
    expect(report.rejections.length).toBe(k.state.rejections.length);
  });

  it('with the default broker list (XTB 0.5%) nothing is rejected for cost; budget verdicts still apply', async () => {
    const data = fixtureData();
    const k = createKasica({ logDir: null, data });
    await k.requestReport();
    expect(k.state.rejections.filter((r) => r.by === 'brokers')).toEqual([]);
    expect(k.state.rejections.filter((r) => r.by === 'budget').map((r) => r.symbol)).toEqual(['GOOGL']);
    expect(k.state.candidates.filter((c) => c.status === 'proposed').map((c) => c.symbol).sort()).toEqual(['JNJ', 'NVDA']);
  });
});
