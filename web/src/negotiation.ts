/**
 * Rows of the "negotiation between agents" list, built from Mozaik events in order:
 * proposal (round 0) → rejection with reason → new proposal (round N, one row) → outcome.
 * Pure function (no React), so it is unit-tested.
 */
export type NegKind = 'proposal' | 'rejected' | 'revised' | 'outcome';
export type NegRow = {
  at: number;
  kind: NegKind;
  who?: 'budget' | 'opportunities' | 'brokers';
  /** Agent 2's own explanation of a new proposal, or the rejection reason / outcome text. */
  text: string;
  ok?: boolean;
  round?: number;
  proposals?: { symbol: string; qty: number; amount: number }[];
  split?: { investable: number; positions: number; perPosition: number };
};
export type NegEvent = { type: string; at: number; payload: any };

/**
 * One event → the next list of rows. `sizedVersions` remembers which `candidates.ready` versions were sized for the
 * budget (only those take part in the negotiation, and only their rejections are listed).
 *
 * A new proposal arrives as two events — `candidates.revised` (why) and `candidates.ready` (what, round ≥ 1). They
 * are merged into ONE "new proposal" row, whichever comes first.
 */
export function negotiationStep(rows: NegRow[], e: NegEvent, sizedVersions: Set<number>): NegRow[] {
  const p = e.payload ?? {};
  if (e.type === 'report.requested') {
    sizedVersions.clear();
    return [];
  }
  if (e.type === 'candidates.ready' && p.sizedForBudget) {
    sizedVersions.add(p.version);
    const round = p.round ?? 0;
    const what = { proposals: p.proposals ?? [], split: p.split };
    if (round === 0) return [...rows, { at: e.at, kind: 'proposal', who: 'opportunities', text: '', round, ...what }];
    const i = rows.findIndex((r) => r.kind === 'revised' && r.round === round);
    if (i >= 0) return rows.map((r, j) => (j === i ? { ...r, ...what } : r));
    return [...rows, { at: e.at, kind: 'revised', who: 'opportunities', text: '', round, ...what }];
  }
  if (e.type === 'candidates.revised') {
    const round = p.round;
    const i = rows.findIndex((r) => r.kind === 'revised' && r.round === round);
    if (i >= 0) return rows.map((r, j) => (j === i ? { ...r, text: p.reason ?? r.text } : r));
    return [...rows, { at: e.at, kind: 'revised', who: 'opportunities', text: p.reason ?? p.symbol ?? '', round }];
  }
  if (e.type === 'candidate.rejected' && sizedVersions.has(p.version)) {
    return [...rows, { at: e.at, kind: 'rejected', who: p.by === 'brokers' ? 'brokers' : 'budget', text: `${p.symbol}: ${p.reason ?? ''}` }];
  }
  if (e.type === 'candidates.settled') {
    return [...rows, { at: e.at, kind: 'outcome', who: 'opportunities', text: p.explanation ?? '', ok: p.result === 'passed' }];
  }
  return rows;
}
