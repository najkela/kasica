import type { PortfolioEntry } from '../data/load.js';
import type { MarketSeries } from '../data/market.js';
import type { Currency, FxRates, PortfolioResult, PositionPL, Sourced } from '../types.js';
import { convert } from './allocation.js';
import { lastClose } from './market.js';
import { derived, round } from './sourcing.js';

/** P/L of one position from the latest snapshot close. Market prices are USD; other currencies use today's NBS rate. */
export function positionPL(entry: PortfolioEntry, series: MarketSeries, currency: Currency, fx: FxRates): PositionPL {
  const close = lastClose(series);
  const qty = entry.qty;
  const costUsd = derived(round(qty.value * entry.buyPrice.value, 2), 'qty × buy price', [qty, entry.buyPrice]);
  const valueUsd = derived(round(qty.value * close.value, 2), 'qty × last close', [qty, close]);
  const plUsd = derived(round(valueUsd.value - costUsd.value, 2), 'value − cost', [valueUsd, costUsd]);
  const plPct = derived(costUsd.value ? round((plUsd.value / costUsd.value) * 100, 2) : 0, 'P/L ÷ cost × 100', [plUsd, costUsd]);
  const inCur = (x: Sourced<number>) => convert(x, 'USD', currency, fx);
  return {
    symbol: entry.symbol,
    demo: entry.demo,
    qty,
    buyPrice: inCur(entry.buyPrice),
    buyDate: entry.buyDate,
    lastClose: inCur(close),
    costBasis: inCur(costUsd),
    value: inCur(valueUsd),
    pl: inCur(plUsd),
    plPct,
  };
}

export function portfolioPL(entries: PortfolioEntry[], market: Record<string, MarketSeries>, currency: Currency, fx: FxRates, comment = ''): PortfolioResult {
  const priced = entries.filter((e) => market[e.symbol]);
  const positions = priced.map((e) => positionPL(e, market[e.symbol]!, currency, fx));
  const sum = (k: 'costBasis' | 'value' | 'pl', f: string) =>
    derived(round(positions.reduce((a, p) => a + p[k].value, 0), 2), f, positions.map((p) => p[k]));
  const totalCost = sum('costBasis', 'sum of position costs');
  const totalValue = sum('value', 'sum of position values');
  const totalPl = derived(round(totalValue.value - totalCost.value, 2), 'total value − total cost', [totalValue, totalCost]);
  const totalPlPct = derived(totalCost.value ? round((totalPl.value / totalCost.value) * 100, 2) : 0, 'total P/L ÷ total cost × 100', [totalPl, totalCost]);
  return {
    currency,
    positions,
    totalCost,
    totalValue,
    totalPl,
    totalPlPct,
    comment,
    unpriced: entries.filter((e) => !market[e.symbol]).map((e) => e.symbol),
  };
}
