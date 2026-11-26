import type { FxRates, Sourced } from '../types.js';
import { derived, round, rule } from './sourcing.js';

/** Kasica policy constants shared by agents 1 and 2 (both must apply the same rule). */
export const INVEST_SHARE = rule(0.5, 'invest at most 50% of projected free capital in one month');
export const MAX_POSITIONS = rule(3, 'at most 3 new positions per report');
export const DEFAULT_POSITION_USD = rule(500, 'default position size before the budget is known');
export const MAX_COST_PCT = rule(3, 'reject a candidate if the cheapest broker costs more than 3% of the position');

/** RSD → other currency using NBS middle rates (RSD per unit). */
export function fromRsd(amountRsd: Sourced<number>, to: 'RSD' | 'USD' | 'EUR', fx: FxRates, d = 2): Sourced<number> {
  if (to === 'RSD') return amountRsd;
  const rate = fx[to];
  return derived(round(amountRsd.value / rate.value, d), `RSD ÷ ${to} rate`, [amountRsd, rate]);
}

export function toRsd(amount: Sourced<number>, from: 'RSD' | 'USD' | 'EUR', fx: FxRates, d = 0): Sourced<number> {
  if (from === 'RSD') return amount;
  const rate = fx[from];
  return derived(round(amount.value * rate.value, d), `${from} × ${from} rate`, [amount, rate]);
}

export function convert(amount: Sourced<number>, from: 'RSD' | 'USD' | 'EUR', to: 'RSD' | 'USD' | 'EUR', fx: FxRates): Sourced<number> {
  if (from === to) return amount;
  if (to === 'RSD') return toRsd(amount, from, fx, 2);
  if (from === 'RSD') return fromRsd(amount, to, fx, 2);
  const rsd = toRsd(amount, from, fx, 6);
  return derived(round(rsd.value / fx[to].value, 2), `${from} → RSD → ${to}`, [amount, fx[from], fx[to]]);
}

/** Investable USD and allowance per position, from the budget agent's projected free capital. */
export function allocation(freeCapitalRsd: Sourced<number>, fx: FxRates, positions: number) {
  const freeUsd = fromRsd(freeCapitalRsd, 'USD', fx);
  const investable = derived(round(Math.max(0, freeUsd.value * INVEST_SHARE.value), 2), 'free capital (USD) × 50%', [freeUsd, INVEST_SHARE]);
  const n = Math.max(1, Math.min(positions, MAX_POSITIONS.value));
  const perPosition = derived(round(investable.value / n, 2), `investable ÷ ${n} positions`, [investable, MAX_POSITIONS]);
  return { freeUsd, investable, perPosition };
}

/** Policy constants that may appear in explanations (each is a sourced Kasica rule). */
export const RULE_NUMBERS = [INVEST_SHARE.value, INVEST_SHARE.value * 100, MAX_POSITIONS.value, DEFAULT_POSITION_USD.value, MAX_COST_PCT.value];
