import { describe, expect, it } from 'vitest';
import { createKasica } from '../src/runtime/kasica.js';
import { loadLatestRecording } from '../src/runtime/replay.js';
import { analyseAll } from '../src/tools/market.js';
import { counterProposal, MAX_ROUNDS, rejectionLog } from '../src/tools/negotiation.js';
import { fixtureData, TEST_FX } from './fixture-data.js';

type Ev = { type: string; payload: any };

async function run(data = fixtureData()) {
  const k = createKasica({ logDir: null, data });
  const events: Ev[] = [];
  k.onEvent((e) => events.push({ type: e.type, payload: e.payload }));
  const report = await k.requestReport();
  return { k, report, events };
}

describe('cross-checks and negotiation between agents 2, 1 and 3 (integration)', () => {
  it('a proposal that fails is answered with a new one, re-checked by both agents, and passes', async () => {
    const { k, report, events } = await run();
    const neg = k.state.negotiation;

    // Round 0 (fixture: allowance ≈ 186.16 USD per position): GOOGL too big for the budget; at the only offerable
    // broker (Raiffeisen, licensed in Serbia, min 10 EUR) every ~180 USD position costs more than 3%.
    const r0 = neg.steps[0]!;
    expect(r0.kind).toBe('initial');
    expect(r0.proposals.map((p) => p.symbol)).toEqual(['NVDA', 'GOOGL', 'JNJ']);
    expect(r0.rejections.filter((r) => r.by === 'budget').map((r) => r.symbol)).toEqual(['GOOGL']);
    expect(r0.rejections.filter((r) => r.by === 'brokers').map((r) => r.symbol).sort()).toEqual(['GOOGL', 'JNJ', 'NVDA']);
    expect(r0.rejections.find((r) => r.symbol === 'NVDA')!.reason).toMatch(/^Kod brokera Raiffeisen banka a\.d\. Beograd trošak je .* iznad granice od 3%\.$/);

    // Round 1: agent 2 answers with a larger amount (one position, the whole 50%-of-free-capital budget).
    const r1 = neg.steps[1]!;
    expect(r1).toMatchObject({ round: 1, kind: 'larger_amount' });
    expect(r1.proposals.map((p) => `${p.symbol} ${p.qty.value} = ${p.amount.value}`)).toEqual(['JNJ 3 = 553.86']);
    expect(r1.rejections).toEqual([]);
    // Round 0 splits 50% of free capital between 3 positions; round 1 gives that whole amount to one position.
    expect(r0.split!.positions).toBe(3);
    expect(r0.split!.perPosition.value).toBeCloseTo(r0.split!.investable.value / 3, 1);
    expect(r1.split!.positions).toBe(1);
    expect(r1.split!.perPosition.value).toBe(r1.split!.investable.value);
    expect(r1.split!.investable.value).toBe(r0.split!.investable.value);
    expect(r1.proposals[0]!.amount.value).toBeLessThanOrEqual(r1.split!.investable.value);
    const details = report.cards[1]!.details.map((d) => `${d.label}: ${d.value}`);
    // Order in the details: split, then the proposal it produced, then the rejections.
    expect(details.findIndex((d) => d.startsWith('Krug 0 — podela'))).toBeLessThan(details.findIndex((d) => d.startsWith('Krug 0 — predlog')));
    expect(details).toContain(`Krug 0 — podela: 50% slobodnog kapitala (558,42 USD) podeljeno na 3 pozicije = 186,14 USD po poziciji`);
    expect(details).toContain(`Krug 1 — podela: ceo iznos od 50% slobodnog kapitala (558,42 USD) za jednu poziciju`);
    expect(events.find((e) => e.type === 'candidates.revised')!.payload.reason).toMatch(/krug 0 je delio 50% slobodnog kapitala \(558,42 USD\) na 3 pozicije, a sada ceo taj iznos ide jednoj/);
    expect(neg.outcome).toMatchObject({ result: 'passed', symbols: ['JNJ'] });

    // The new proposal travelled as Mozaik events and was checked again by agents 1 and 3 (same candidates.ready).
    const order = events.filter((e) => /^candidate|^candidates\./.test(e.type)).map((e) => e.type);
    const revised = order.indexOf('candidates.revised');
    expect(revised).toBeGreaterThan(order.indexOf('candidate.rejected'));
    expect(order.slice(revised)).toEqual(['candidates.revised', 'candidates.ready', 'candidates.settled']);
    expect(k.state.candidateCosts.find((c) => c.symbol === 'JNJ')!.cost.costPct.value).toBeLessThanOrEqual(3);

    // Agent 5 starts only after the negotiation is settled and shows the passing candidate.
    const settledAt = events.findIndex((e) => e.type === 'candidates.settled');
    const judgeAt = events.findIndex((e) => e.type === 'agent.started' && e.payload.agent === 'judge');
    expect(judgeAt).toBeGreaterThan(settledAt);
    expect(report.cards[2]!.headline).toMatch(/^JNJ: Raiffeisen banka a\.d\. Beograd, trošak/);
    expect(report.negotiation!.steps).toHaveLength(2);
  });

  it('when nothing passes both checks, that is the result — shown and explained (the 50% and 3% limits are not changed)', async () => {
    // Scenario: the licensed broker's minimum commission is 100 EUR (test data only), so no purchase that fits
    // the budget can cost 3% or less.
    const base = fixtureData();
    const data = {
      ...base,
      brokers: base.brokers.map((b) => (b.id === 'raiffeisen' ? { ...b, commission: { ...b.commission, minimum: { ...b.commission.minimum, value: 100 } } } : b)),
    };
    const { k, report, events } = await run(data);
    expect(k.state.negotiation.outcome!.result).toBe('none');
    expect(k.state.negotiation.outcome!.explanation).toMatch(/^Nijedan predlog ne prolazi oba uslova: kod brokera Raiffeisen banka a\.d\. Beograd trošak pada na 3% tek od kupovine od .* USD, a budžet ovog meseca dozvoljava najviše .* USD/);
    expect(k.state.candidates.filter((c) => c.status === 'proposed')).toEqual([]);
    expect(events.some((e) => e.type === 'candidates.settled' && e.payload.result === 'none')).toBe(true);
    expect(report.cards[1]!.headline).toMatch(/Nijedna zelena akcija nije prošla/);
    expect(report.cards[2]!.headline).toBe('Nijedna kupovina ne prolazi proveru troškova kod brokera sa dozvolom u Srbiji.');
    expect(report.cards[2]!.details[0]).toMatchObject({ label: 'Zašto' });
  });

  it(`never more than ${MAX_ROUNDS} counter-proposals; a tried candidate is not proposed again (other candidate)`, async () => {
    const { k } = await run();
    expect(k.state.negotiation.steps.length).toBeLessThanOrEqual(MAX_ROUNDS + 1);
    const cands = analyseAll(fixtureData().market);
    const free = k.state.budget!.projectedFreeCapital;
    const first = counterProposal(cands, new Set(['NVDA', 'GOOGL', 'JNJ']), new Set(), free, TEST_FX, fixtureData().brokers)!;
    expect(first).toMatchObject({ kind: 'larger_amount', symbol: 'JNJ' });
    const second = counterProposal(cands, new Set(['NVDA', 'GOOGL', 'JNJ']), new Set(['JNJ']), free, TEST_FX, fixtureData().brokers);
    if (second) {
      expect(second.symbol).not.toBe('JNJ');
      expect(second.broker.cost.costPct.value).toBeLessThanOrEqual(3);
    }
  });

  it('"checks between agents" lists every rejection from every round, not only the final proposal', async () => {
    const { k, report } = await run();
    const neg = k.state.negotiation;
    const all = neg.steps.flatMap((st) => st.rejections.map((r) => `${st.round} ${r.symbol} ${r.by}`));
    // Round 0 was rejected 4 times; the final proposal (round 1, JNJ) passed — so the applied verdicts are empty…
    expect(all).toHaveLength(4);
    expect(report.rejections).toEqual([]);
    // …but the panel's list still shows all four round-0 rejections, with their round and reason.
    expect(report.rejectionLog!.map((r) => `${r.round} ${r.symbol} ${r.by}`)).toEqual(all);
    for (const r of report.rejectionLog!) expect(r.reason).toMatch(/\S/);
  });

  it('rejectionLog keeps the order of rounds and falls back to the applied verdicts without a negotiation', () => {
    const rej = (symbol: string, by: 'budget' | 'brokers', version: number) => ({ symbol, by, reason: `r ${symbol}`, reportId: 'x', version });
    const log = rejectionLog(
      {
        steps: [
          { round: 0, version: 2, kind: 'initial', proposals: [], rejections: [rej('A', 'budget', 2), rej('B', 'brokers', 2)] },
          { round: 1, version: 3, kind: 'larger_amount', proposals: [], rejections: [rej('B', 'brokers', 3)] },
          { round: 2, version: 4, kind: 'other_candidate', proposals: [], rejections: [rej('C', 'budget', 4)] },
        ],
      },
      [rej('C', 'budget', 4)],
    );
    expect(log.map((r) => `${r.round}:${r.symbol}:${r.by}`)).toEqual(['0:A:budget', '0:B:brokers', '1:B:brokers', '2:C:budget']);
    expect(rejectionLog({ steps: [] }, [rej('Z', 'brokers', 1)])).toEqual([rej('Z', 'brokers', 1)]);
  });

  it('the recorded live run (no rejectionLog in its report) still lists every round-0 rejection from its negotiation', () => {
    const rec = loadLatestRecording()!.recording;
    const steps = rec.report.negotiation!.steps;
    const expected = steps.flatMap((st) => st.rejections.map((r) => `${st.round} ${r.symbol} ${r.by}`));
    expect(expected.length).toBeGreaterThan(0);
    const shown = rec.report.rejectionLog ?? rejectionLog(rec.report.negotiation, rec.report.rejections);
    expect(shown.map((r) => `${r.round} ${r.symbol} ${r.by}`)).toEqual(expected);
  });

  it('reasons are in English when the interface is English', async () => {
    const k = createKasica({ logDir: null, data: fixtureData() });
    k.state.settings.lang = 'en';
    await k.requestReport();
    const reasons = k.state.negotiation.steps.flatMap((s) => s.rejections.map((r) => r.reason));
    expect(reasons.length).toBeGreaterThan(0);
    for (const r of reasons) expect(r).toMatch(/^(At |Position )/);
  });
});
