import type { Broker } from '../data/load.js';
import type { Currency, FxRates, Sourced, TradeCost } from '../types.js';
import { convert, MAX_COST_PCT } from './allocation.js';
import { derived, round } from './sourcing.js';

const num = (s: Sourced<number | null>): Sourced<number> | undefined => (typeof s.value === 'number' ? (s as Sourced<number>) : undefined);

/** A cost can be computed only where the firm publishes its fee for buying shares. */
export const hasPublishedFees = (b: Broker) => b.feeStatus === 'published' && b.offersShareTrading.value && num(b.commission.percent) !== undefined;

/**
 * Cost of one buy of `amount` (in `currency`) at a broker, from the fees the broker publishes:
 *   commission = 0 if the broker publishes a free monthly turnover the trade fits in (assumes no other trades this month),
 *                else max(percent × amount, minimum)   (minimum converted from the broker's fee currency)
 *   fx         = FX conversion % × amount, or null when the broker does not publish it (then the total excludes it)
 * Annual custody is reported separately (not per trade). Public information only — no legal or tax interpretation.
 * Returns undefined for brokers without published share-buying fees.
 */
export function tradeCost(broker: Broker, amount: Sourced<number>, currency: Currency, fx: FxRates) {
  if (!hasPublishedFees(broker)) return undefined;
  const pct = num(broker.commission.percent)!;
  const minRaw = num(broker.commission.minimum);
  const minimum = minRaw ? convert(minRaw, broker.commission.currency, currency, fx) : undefined;
  const freeRaw = broker.commission.freeUpToMonthlyTurnover ? num(broker.commission.freeUpToMonthlyTurnover) : undefined;
  const freeLimit = freeRaw ? convert(freeRaw, broker.commission.currency, currency, fx) : undefined;

  let commission: Sourced<number>;
  if (freeLimit && amount.value <= freeLimit.value) {
    commission = derived(0, `free up to ${freeRaw!.value} ${broker.commission.currency} monthly turnover (assumes no other trades this month)`, [amount, freeRaw!]);
  } else {
    const byPct = (amount.value * pct.value) / 100;
    commission = derived(
      round(Math.max(byPct, minimum?.value ?? 0), 2),
      minimum ? `max(${pct.value}% × amount, minimum ${minimum.value} ${currency})` : `${pct.value}% × amount`,
      minimum ? [amount, pct, minimum] : [amount, pct],
    );
  }
  const fxPct = num(broker.fxConversionPct);
  const fxFee: Sourced<number | null> = fxPct
    ? derived(round((amount.value * fxPct.value) / 100, 2), `${fxPct.value}% FX conversion × amount`, [amount, fxPct])
    : { value: null, source: broker.fxConversionPct.source, asOf: broker.fxConversionPct.asOf };
  const total = fxPct
    ? derived(round(commission.value + (fxFee.value as number), 2), 'commission + FX conversion', [commission, fxFee as Sourced<number>])
    : derived(commission.value, 'commission only (the FX conversion fee is not published)', [commission]);
  const costPct = derived(amount.value > 0 ? round((total.value / amount.value) * 100, 2) : 0, 'total cost ÷ amount × 100', [total, amount]);
  const cost: TradeCost = { tradeAmount: amount, cost: total, costPct, currency, ...(fxPct ? {} : { fxFeeNotPublished: true }) };
  return { brokerId: broker.id, brokerName: broker.name, licensedInSerbia: broker.licensedInSerbia.value, commission, fxFee, cost };
}

export type BrokerCost = NonNullable<ReturnType<typeof tradeCost>>;

/** Costs at every broker that publishes its share-buying fees. */
export function costsAtAllBrokers(brokers: Broker[], amount: Sourced<number>, currency: Currency, fx: FxRates): BrokerCost[] {
  return brokers.map((b) => tradeCost(b, amount, currency, fx)).filter((c): c is BrokerCost => c !== undefined);
}

export function cheapestBroker(brokers: Broker[], amount: Sourced<number>, currency: Currency, fx: FxRates): BrokerCost | undefined {
  return [...costsAtAllBrokers(brokers, amount, currency, fx)].sort((a, b) => a.cost.cost.value - b.cost.cost.value)[0];
}

/** Cheapest broker that is licensed in Serbia and publishes its fees. */
export function cheapestLicensed(brokers: Broker[], amount: Sourced<number>, currency: Currency, fx: FxRates): BrokerCost | undefined {
  return cheapestBroker(brokers.filter((b) => b.licensedInSerbia.value), amount, currency, fx);
}

export const SAMPLE_TRADES_USD = [100, 500, 1000];

/** Public facts per broker, as the agent and the UI show them. */
export function brokerFacts(b: Broker) {
  return {
    id: b.id,
    name: b.name,
    type: b.type,
    regulator: b.regulator,
    feeStatus: b.feeStatus,
    feeNote: b.feeNote,
    tariff: b.tariff,
    licensedInSerbia: b.licensedInSerbia,
    investorProtectionFund: b.investorProtectionFund,
    offersShareTrading: b.offersShareTrading,
    commissionPercent: b.commission.percent,
    commissionMinimum: { ...b.commission.minimum, currency: b.commission.currency },
    ...(b.commission.freeUpToMonthlyTurnover ? { freeUpToMonthlyTurnover: { ...b.commission.freeUpToMonthlyTurnover, currency: b.commission.currency } } : {}),
    ...(b.maxCommission ? { maxCommission: b.maxCommission } : {}),
    custodyAnnualPct: b.custodyAnnualPct,
    ...(b.maxCustodyPct ? { maxCustodyPct: b.maxCustodyPct } : {}),
    fxConversionPct: b.fxConversionPct,
    usefulTools: b.usefulTools,
    riskyTools: b.riskyTools,
  };
}

/** Cross-check rule: reject when even the cheapest broker costs more than 3% of the position. */
export function exceedsCostLimit(costPct: number): boolean {
  return costPct > MAX_COST_PCT.value;
}
