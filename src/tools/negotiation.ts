/**
 * Negotiation between agents 2 (opportunities), 1 (budget) and 3 (brokers), as pure functions.
 *
 * Round 0 splits the monthly investable amount (50% of projected free capital) between up to 3 green candidates.
 * When no proposed candidate survives the budget and broker checks, agent 2 answers with a counter-proposal that
 * gives that whole amount to ONE position: the same candidate (larger amount) or another green one. Agents 1 and 3
 * check it again. At most MAX_ROUNDS counter-proposals. "Nothing passes" is a valid, explained outcome.
 *
 * What changes and what does not: the 50%-of-free-capital limit and the 3% cost limit are never changed. The split
 * does change — the budget check allows "investable ÷ number of proposed positions" per position, so with one
 * position it allows the whole investable amount instead of a third of it.
 */
import type { Broker } from '../data/load.js';
import type { Candidate, FxRates, Lang, Negotiation, Rejection, Sourced } from '../types.js';
import { allocation, MAX_COST_PCT } from './allocation.js';
import { cheapestLicensed, type BrokerCost } from './brokers.js';
import { derived, round } from './sourcing.js';

export const MAX_ROUNDS = 2;

export type CounterKind = 'larger_amount' | 'other_candidate';

export type CounterProposal = {
  kind: CounterKind;
  symbol: string;
  qty: Sourced<number>;
  amount: Sourced<number>;
  broker: BrokerCost;
};

/** Single-position sizing at the full monthly investable amount (50% of free capital). */
export function concentratedPosition(c: Candidate, freeCapitalRsd: Sourced<number>, fx: FxRates) {
  const { investable } = allocation(freeCapitalRsd, fx, 1);
  const qtyV = Math.floor(investable.value / c.lastClose.value);
  if (qtyV < 1) return undefined;
  const qty = derived(qtyV, 'floor(investable ÷ last close) — one position', [investable, c.lastClose]);
  const amount = derived(round(qtyV * c.lastClose.value, 2), 'qty × last close', [qty, c.lastClose]);
  return { qty, amount, investable };
}

/**
 * Agent 2's counter-proposal: among green candidates not tried yet at full size, the one whose cheapest offerable
 * (licensed in Serbia, published fees) broker cost is lowest and within the cost limit. Undefined if none qualifies.
 */
export function counterProposal(
  cands: Candidate[],
  previouslyProposed: Set<string>,
  tried: Set<string>,
  freeCapitalRsd: Sourced<number>,
  fx: FxRates,
  brokers: Broker[],
): CounterProposal | undefined {
  const options = cands
    .filter((c) => c.indicator.signal === 'green' && !tried.has(c.symbol))
    .flatMap((c) => {
      const pos = concentratedPosition(c, freeCapitalRsd, fx);
      const broker = pos && cheapestLicensed(brokers, pos.amount, 'USD', fx);
      if (!pos || !broker || broker.cost.costPct.value > MAX_COST_PCT.value) return [];
      return [{ c, pos, broker }];
    })
    .sort((a, b) => a.broker.cost.costPct.value - b.broker.cost.costPct.value || b.c.change30dPct.value - a.c.change30dPct.value);
  const best = options[0];
  if (!best) return undefined;
  return {
    kind: previouslyProposed.has(best.c.symbol) ? 'larger_amount' : 'other_candidate',
    symbol: best.c.symbol,
    qty: best.pos.qty,
    amount: best.pos.amount,
    broker: best.broker,
  };
}

/** Smallest purchase (USD) at which the cheapest offerable broker costs at most the limit, for the explanation. */
export function minimumViableAmount(brokers: Broker[], fx: FxRates): Sourced<number> | undefined {
  // Search whole USD amounts: cost% only falls as the amount grows while a minimum commission dominates.
  for (let a = 10; a <= 1_000_000; a = a < 1000 ? a + 1 : Math.ceil(a * 1.01)) {
    const b = cheapestLicensed(brokers, { value: a, source: 'search', asOf: '' }, 'USD', fx);
    if (!b) return undefined;
    if (b.cost.costPct.value <= MAX_COST_PCT.value) {
      return derived(a, `smallest whole-USD purchase with cost ≤ ${MAX_COST_PCT.value}% at ${b.brokerName}`, [MAX_COST_PCT, fx.EUR, fx.USD]);
    }
  }
  return undefined;
}

export function noneExplanation(lang: Lang, investable: Sourced<number>, minViable: Sourced<number> | undefined, brokerName: string | undefined): string {
  const sr = lang === 'sr';
  if (!minViable || !brokerName) {
    return sr
      ? 'Nijedan broker sa dozvolom u Srbiji ne objavljuje tarifu za kupovinu akcija, pa trošak ne može da se proveri.'
      : 'No broker licensed in Serbia publishes a tariff for buying shares, so the cost cannot be checked.';
  }
  const f = (x: number) => x.toLocaleString(sr ? 'sr-Latn-RS' : 'en-US', { maximumFractionDigits: 2 });
  return sr
    ? `Nijedan predlog ne prolazi oba uslova: kod brokera ${brokerName} trošak pada na ${MAX_COST_PCT.value}% tek od kupovine od ${f(minViable.value)} USD, a budžet ovog meseca dozvoljava najviše ${f(investable.value)} USD (50% slobodnog kapitala) — a nijedna zelena akcija ne staje u taj iznos uz trošak do ${MAX_COST_PCT.value}%.`
    : `No proposal passes both checks: at ${brokerName} the cost falls to ${MAX_COST_PCT.value}% only from a ${f(minViable.value)} USD purchase, while this month's budget allows at most ${f(investable.value)} USD (50% of free capital) — and no green stock fits that amount at a cost of ${MAX_COST_PCT.value}% or less.`;
}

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
