import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FxRates, Sourced } from '../types.js';
import { loadMarket, type MarketPreference, type MarketSeries } from './market.js';
import { generateStatement, type AvatarData, type PricesData, type Statement } from './statement.js';

export type Avatar = AvatarData & {
  name: string;
  description: string;
  variablePlan: { category: string; name: string; plan: Sourced<number> }[];
  fixedCosts: { id: string; name: string; amount: Sourced<number>; dueDay: Sourced<number> }[];
};

export type Prices = PricesData;

export type Broker = {
  id: string;
  name: string;
  type: string;
  regulator: string;
  licensedInSerbia: Sourced<boolean>;
  investorProtectionFund: Sourced<boolean | null>;
  commission: { percent: Sourced<number> & { sourceUrl?: string | null }; minimum: Sourced<number> & { sourceUrl?: string | null }; currency: 'EUR' | 'USD' | 'RSD' };
  custodyFeeMonthly: { amount: Sourced<number> & { sourceUrl?: string | null }; currency: 'EUR' | 'USD' | 'RSD' };
  fxConversionPct: Sourced<number> & { sourceUrl?: string | null };
  usefulTools: string[];
  riskyTools: string[];
};

export type PortfolioEntry = { symbol: string; demo: boolean; qty: Sourced<number>; buyPrice: Sourced<number>; buyDate: string };

export type DataBundle = {
  avatar: Avatar;
  prices: Prices;
  fx: FxRates;
  brokers: Broker[];
  portfolio: PortfolioEntry[];
  statement: Statement;
  market: Record<string, MarketSeries>;
  marketKind: 'snapshot' | 'fixture';
};

export type LoadOptions = { root?: string; market?: MarketPreference };

function readJson<T>(root: string, name: string): T {
  return JSON.parse(readFileSync(join(root, name), 'utf8')) as T;
}

/** Reads everything from `data/` (no network). Falls back to the fixture market data and a generated statement. */
export function loadData(opts: LoadOptions = {}): DataBundle {
  const root = opts.root ?? 'data';
  const avatar = readJson<Avatar>(root, 'avatar.json');
  const prices = readJson<Prices>(root, 'prices.json');
  const fxFile = readJson<{ USD: Sourced<number>; EUR: Sourced<number> }>(root, 'fx.json');
  const brokers = readJson<{ brokers: Broker[] }>(root, 'brokers.json').brokers;
  const portfolio = readJson<{ positions: PortfolioEntry[] }>(root, 'portfolio.json').positions;
  const statement = existsSync(join(root, 'statement.json'))
    ? readJson<Statement>(root, 'statement.json')
    : generateStatement(avatar, prices);
  const { series, kind } = loadMarket(root, opts.market ?? 'auto');
  const fx: FxRates = {
    USD: { value: fxFile.USD.value, source: fxFile.USD.source, asOf: fxFile.USD.asOf },
    EUR: { value: fxFile.EUR.value, source: fxFile.EUR.source, asOf: fxFile.EUR.asOf },
  };
  return { avatar, prices, fx, brokers, portfolio, statement, market: series, marketKind: kind };
}
