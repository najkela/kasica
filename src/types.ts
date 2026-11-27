/** Every number shown to the user is a Sourced value, computed by code. */
export type Sourced<T> = { value: T; source: string; asOf: string };
export type Currency = 'RSD' | 'USD' | 'EUR';
export type Lang = 'sr' | 'en';

export const FIXTURE_SOURCE = 'FIXTURE — not real market data';

export function sourced<T>(value: T, source: string, asOf: string): Sourced<T> {
  return { value, source, asOf };
}

/** Generated market data (used only when the Alpha Vantage snapshot is missing) — flagged in the UI. */
export function isFixtureSource(source: string): boolean {
  return source.includes('FIXTURE');
}

export type Settings = { lang: Lang; livingCurrency: Currency; investCurrency: Currency };
export type FxRates = { USD: Sourced<number>; EUR: Sourced<number> };

export type AgentKey = 'budget' | 'opportunities' | 'brokers' | 'portfolio' | 'judge';
export const SPECIALISTS = ['budget', 'opportunities', 'brokers', 'portfolio'] as const;
export type SpecialistKey = (typeof SPECIALISTS)[number];

// ---------- Agent 1 ----------
export type CategoryStatus = {
  category: string;
  plan: Sourced<number>;
  spent: Sourced<number>;
  deviationPct: Sourced<number>;
  /** Spend expected by today if spending were linear over the month. */
  proRataPlan: Sourced<number>;
};
export type BudgetResult = {
  month: string;
  balance: Sourced<number>;
  income: Sourced<number>;
  fixedCosts: { id?: string; name: string; amount: Sourced<number>; paid: Sourced<boolean> }[];
  categories: CategoryStatus[];
  daysLeft: Sourced<number>;
  projectedFreeCapital: Sourced<number>;
  previousMonth: { month: string; variableSpent: Sourced<number>; currentVariableSpent: Sourced<number>; changePct: Sourced<number> };
  advice: string[];
};

// ---------- Agent 2 ----------
export type IndicatorResult = {
  fast: Sourced<number>;
  slow: Sourced<number>;
  macd: Sourced<number>;
  sig1: Sourced<number>;
  sig1Prev: Sourced<number>;
  signal: 'green' | 'red';
  validBars: number;
  note: string;
};
export type Position = { qty: Sourced<number>; amount: Sourced<number>; currency: 'USD'; sizedFor: 'default' | 'budget' };
export type Candidate = {
  symbol: string;
  lastClose: Sourced<number>;
  change30dPct: Sourced<number>;
  volatility20dPct: Sourced<number>;
  indicator: IndicatorResult;
  position?: Position;
  status: 'proposed' | 'watch' | 'rejected';
  rejections: Rejection[];
  reasoning: string;
};
export type Rejection = { symbol: string; by: 'budget' | 'brokers'; reason: string; reportId: string; version?: number };

// ---------- Agent 3 ----------
/** `fxFeeNotPublished`: the broker does not publish an FX conversion fee, so `cost` is the commission only. */
export type TradeCost = { tradeAmount: Sourced<number>; cost: Sourced<number>; costPct: Sourced<number>; currency: Currency; fxFeeNotPublished?: boolean };
export type FeeStatus = 'published' | 'max_only' | 'not_offered';
export type BrokerResult = {
  id: string;
  name: string;
  type: string;
  regulator: string;
  feeStatus: FeeStatus;
  feeNote: string;
  tariff: { title: string; url: string; validFrom: string };
  licensedInSerbia: Sourced<boolean>;
  investorProtectionFund: Sourced<boolean | null>;
  offersShareTrading: Sourced<boolean>;
  commissionPercent: Sourced<number | null>;
  commissionMinimum: Sourced<number | null> & { currency: Currency };
  custodyAnnualPct: Sourced<number | null> & { plusVat?: boolean };
  fxConversionPct: Sourced<number | null>;
  /** Empty when the broker does not publish its share-buying fees. */
  sampleCosts: TradeCost[];
  usefulTools: string[];
  riskyTools: string[];
  comment: string;
};
export type CandidateCost = {
  symbol: string;
  brokerId: string;
  brokerName: string;
  licensedInSerbia: boolean;
  cost: TradeCost;
  /** Cheapest broker NOT licensed in Serbia (shown for reference only; never part of the decision). */
  unlicensedReference?: { brokerId: string; brokerName: string; cost: TradeCost };
};

// ---------- Negotiation (agents 2 ↔ 1 and 3) ----------
export type ProposalLine = { symbol: string; qty: Sourced<number>; amount: Sourced<number> };
/**
 * How the monthly investable amount (50% of free capital) is split in a round: round 0 divides it between the
 * proposed positions (up to 3); a counter-proposal gives the whole amount to one position.
 */
export type ProposalSplit = { investable: Sourced<number>; positions: number; perPosition: Sourced<number> };
export type NegotiationStep = {
  round: number;
  version: number;
  kind: 'initial' | 'larger_amount' | 'other_candidate';
  proposals: ProposalLine[];
  rejections: Rejection[];
  split?: ProposalSplit;
};
export type NegotiationOutcome = { result: 'passed' | 'none'; symbols: string[]; explanation: string };
export type Negotiation = { steps: NegotiationStep[]; outcome?: NegotiationOutcome };

// ---------- Agent 4 ----------
export type PositionPL = {
  symbol: string;
  demo: boolean;
  qty: Sourced<number>;
  buyPrice: Sourced<number>;
  buyDate: string;
  lastClose: Sourced<number>;
  costBasis: Sourced<number>;
  value: Sourced<number>;
  pl: Sourced<number>;
  plPct: Sourced<number>;
};
export type PortfolioResult = {
  currency: Currency;
  positions: PositionPL[];
  totalCost: Sourced<number>;
  totalValue: Sourced<number>;
  totalPl: Sourced<number>;
  totalPlPct: Sourced<number>;
  comment: string;
  /** Positions without market data in the snapshot (not valued). */
  unpriced?: string[];
};

// ---------- Agent 5 ----------
export type DetailLine = {
  label: string;
  value: number | string | boolean | null;
  unit?: string;
  source?: string;
  asOf?: string;
  placeholder?: boolean;
};
export type CardId = 'budget' | 'opportunities' | 'broker' | 'portfolio' | 'main';
export type ReportCard = {
  id: CardId;
  title: string;
  headline: string;
  /** Model-written comment (number-checked). */
  comment?: string;
  details: DetailLine[];
  placeholderWarning?: string;
  missing?: boolean;
  disclaimer: string;
};
export type Report = {
  id: string;
  cards: ReportCard[];
  removedUnsourced: string[];
  missingAgents: SpecialistKey[];
  /** Verdicts on the final proposal (applied to the candidates). */
  rejections: Rejection[];
  /** Every rejection from every negotiation round, in order (shown in "checks between agents"). Absent in older recordings. */
  rejectionLog?: (Rejection & { round?: number; kind?: NegotiationStep['kind'] })[];
  negotiation?: Negotiation;
  createdAt: string;
};

export type TimelineEntry = { agent: string; event: string; at: string; detail?: string };
export type AgentRun = { agent: AgentKey; reportId: string; startedAt: number; finishedAt?: number };
