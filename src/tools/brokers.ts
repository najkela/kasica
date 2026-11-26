import type { Broker } from '../data/load.js';
import type { Currency, FxRates, Sourced, TradeCost } from '../types.js';
import { convert, MAX_COST_PCT } from './allocation.js';
import { derived, round } from './sourcing.js';

/**
 * Cost of one buy of `amount` (in `currency`) at a broker:
 *   commission = max(percent × amount, minimum)   (minimum converted from the broker's fee currency)
 *   fx         = FX conversion % × amount          (the client funds the trade from RSD)
 * Monthly custody is reported separately (not per trade). Public placeholder fees — no legal or tax interpretation.
 */
export function tradeCost(broker: Broker, amount: Sourced<number>, currency: Currency, fx: FxRates) {
  const pct = broker.commission.percent;
  const minimum = convert(broker.commission.minimum, broker.commission.currency, currency, fx);
  const byPct = (amount.value * pct.value) / 100;
  const commission = derived(round(Math.max(byPct, minimum.value), 2), `max(${pct.value}% × amount, minimum ${minimum.value} ${currency})`, [amount, pct, minimum]);
  const fxFee = derived(round((amount.value * broker.fxConversionPct.value) / 100, 2), `${broker.fxConversionPct.value}% FX conversion × amount`, [amount, broker.fxConversionPct]);
  const total = derived(round(commission.value + fxFee.value, 2), 'commission + FX conversion', [commission, fxFee]);
  const costPct = derived(amount.value > 0 ? round((total.value / amount.value) * 100, 2) : 0, 'total cost ÷ amount × 100', [total, amount]);
  const cost: TradeCost = { tradeAmount: amount, cost: total, costPct, currency };
  return { brokerId: broker.id, brokerName: broker.name, commission, fxFee, cost };
}

export function costsAtAllBrokers(brokers: Broker[], amount: Sourced<number>, currency: Currency, fx: FxRates) {
  return brokers.map((b) => tradeCost(b, amount, currency, fx));
}

export function cheapestBroker(brokers: Broker[], amount: Sourced<number>, currency: Currency, fx: FxRates) {
  const all = costsAtAllBrokers(brokers, amount, currency, fx);
  return [...all].sort((a, b) => a.cost.cost.value - b.cost.cost.value)[0]!;
}

/** Cheapest broker that is licensed in Serbia AND a member of the investor protection fund (for the risk note). */
export function cheapestProtected(brokers: Broker[], amount: Sourced<number>, currency: Currency, fx: FxRates) {
  const eligible = brokers.filter((b) => b.licensedInSerbia.value && b.investorProtectionFund.value === true);
  return eligible.length ? cheapestBroker(eligible, amount, currency, fx) : undefined;
}

export function custodyMonthly(broker: Broker, currency: Currency, fx: FxRates): Sourced<number> {
  return convert(broker.custodyFeeMonthly.amount, broker.custodyFeeMonthly.currency, currency, fx);
}

export const SAMPLE_TRADES_USD = [100, 500, 1000];

/** Public facts per broker, as the agent and the UI show them. */
export function brokerFacts(b: Broker, fx: FxRates) {
  return {
    id: b.id,
    name: b.name,
    type: b.type,
    regulator: b.regulator,
    licensedInSerbia: b.licensedInSerbia,
    investorProtectionFund: b.investorProtectionFund,
    commissionPercent: b.commission.percent,
    commissionMinimum: { ...b.commission.minimum, currency: b.commission.currency },
    custodyMonthlyUsd: custodyMonthly(b, 'USD', fx),
    fxConversionPct: b.fxConversionPct,
    usefulTools: b.usefulTools,
    riskyTools: b.riskyTools,
  };
}

/** Cross-check rule: reject when even the cheapest broker costs more than 3% of the position. */
export function exceedsCostLimit(costPct: number): boolean {
  return costPct > MAX_COST_PCT.value;
}
