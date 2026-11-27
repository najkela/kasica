/**
 * Every rejection of a report, from every negotiation round in order (round 0 first). Dependency-free, so the server
 * (report assembly) and the web page (older recordings without `rejectionLog`) use the same function.
 */
import type { Negotiation, Rejection } from './types.js';

export type LoggedRejection = Rejection & { round?: number; kind?: Negotiation['steps'][number]['kind'] };

/**
 * Every rejection of the report, from every negotiation round in order (round 0 first). The candidate statuses only
 * carry the verdicts on the final proposal; this log keeps the earlier rounds for the "checks between agents" panel.
 * Without a negotiation (e.g. the budget agent failed), the verdicts agent 5 applied are returned as they are.
 */
export function rejectionLog(negotiation: Negotiation | undefined, applied: Rejection[]): LoggedRejection[] {
  const steps = negotiation?.steps ?? [];
  if (!steps.length) return applied.map((r) => ({ ...r }));
  return steps.flatMap((st) => st.rejections.map((r) => ({ ...r, round: st.round, kind: st.kind })));
}
