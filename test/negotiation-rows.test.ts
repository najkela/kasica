import { describe, expect, it } from 'vitest';
import { createKasica } from '../src/runtime/kasica.js';
import { negotiationStep, type NegRow } from '../web/src/negotiation.js';
import { fixtureData } from './fixture-data.js';

const rowsOf = (events: { type: string; at: number; payload: any }[]) => {
  const sized = new Set<number>();
  return events.reduce<NegRow[]>((rows, e) => negotiationStep(rows, e, sized), []);
};

describe('activity panel: negotiation rows', () => {
  it('a real run: proposal → rejections → ONE new-proposal row (revised + ready merged) → outcome', async () => {
    const k = createKasica({ logDir: null, data: fixtureData() });
    const events: { type: string; at: number; payload: any }[] = [];
    k.onEvent((e) => events.push({ type: e.type, at: Date.parse(e.at), payload: e.payload }));
    await k.requestReport();
    const rows = rowsOf(events);
    expect(rows.map((r) => r.kind)).toEqual(['proposal', 'rejected', 'rejected', 'rejected', 'rejected', 'revised', 'outcome']);
    const revised = rows.filter((r) => r.kind === 'revised');
    expect(revised).toHaveLength(1);
    // The merged row carries both the reason (candidates.revised) and the proposal itself (candidates.ready, round 1).
    expect(revised[0]!.round).toBe(1);
    expect(revised[0]!.text).toMatch(/^Veći iznos: JNJ 3 kom\. = 553,86 USD \(krug 0 je delio 50% slobodnog kapitala/);
    expect(revised[0]!.proposals).toEqual([{ symbol: 'JNJ', qty: 3, amount: 553.86 }]);
    expect(revised[0]!.split).toMatchObject({ positions: 1 });
    expect(rows[0]!.split).toMatchObject({ positions: 3 });
  });

  it('merges in either order and keeps rounds apart', () => {
    const ready = (round: number, version: number) => ({ type: 'candidates.ready', at: version, payload: { sizedForBudget: true, round, version, proposals: [{ symbol: 'X', qty: 1, amount: 1 }] } });
    const revised = (round: number) => ({ type: 'candidates.revised', at: round, payload: { round, reason: `why ${round}` } });
    const a = rowsOf([ready(0, 1), revised(1), ready(1, 2), ready(2, 3), revised(2)]);
    expect(a.map((r) => `${r.kind}:${r.round}:${r.text}`)).toEqual(['proposal:0:', 'revised:1:why 1', 'revised:2:why 2']);
    expect(a[2]!.proposals).toHaveLength(1);
    // Unsized (pre-budget) proposals and their rejections are not part of the negotiation.
    const b = rowsOf([
      { type: 'candidates.ready', at: 0, payload: { sizedForBudget: false, version: 1 } },
      { type: 'candidate.rejected', at: 1, payload: { version: 1, symbol: 'X', by: 'brokers', reason: 'r' } },
    ]);
    expect(b).toEqual([]);
  });
});
