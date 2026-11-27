import { RuntimeState } from '@mozaik-ai/core';
import type { PortfolioEntry } from './data/load.js';
import type {
  AgentRun, BrokerResult, Negotiation, BudgetResult, Candidate, CandidateCost, FxRates, PortfolioResult, Rejection, Report,
  Settings, TimelineEntry,
} from './types.js';

export type ChatTurn = {
  questionId: string;
  question: string;
  /** Detected from the question (falls back to the app setting). */
  lang: 'sr' | 'en';
  /** The client wrote in Cyrillic → the answer is written back in Cyrillic. */
  cyrillic: boolean;
  claims: string[];
  partials: { agent: string; text: string }[];
  /** Numbers returned by tools while answering (allowed in the answer). */
  facts: Set<number>;
  answer?: string;
  removed: string[];
  askedAt: string;
};

export class AppState extends RuntimeState {
  settings: Settings = { lang: 'sr', livingCurrency: 'RSD', investCurrency: 'USD' };
  fx!: FxRates;
  budget?: BudgetResult;
  candidates: Candidate[] = [];
  candidatesSizedForBudget = false;
  /** Bumped on every `candidates.ready`; cross-check verdicts refer to a version. */
  candidatesVersion = 0;
  brokerAnalysis?: BrokerResult[];
  candidateCosts: CandidateCost[] = [];
  /** Proposal → check → counter-proposal rounds between agents 2, 1 and 3 for the current report. */
  negotiation: Negotiation = { steps: [] };
  portfolio?: PortfolioResult;
  /** Client's positions (seeded from data/portfolio.json, extended by the purchase form). */
  portfolioEntries: PortfolioEntry[] = [];
  report?: Report;
  timeline: TimelineEntry[] = [];
  // bookkeeping
  currentReportId?: string;
  agentRuns: AgentRun[] = [];
  rejections: Rejection[] = [];
  /** Numbers returned by any tool during the current report (the only numbers model text may use). */
  reportFacts = new Set<number>();
  errors: { agent: string; reportId?: string; reason: string; at: string }[] = [];
  chat: ChatTurn[] = [];
  llm = { calls: 0, inputTokens: 0, outputTokens: 0, byModel: {} as Record<string, { calls: number; inputTokens: number; outputTokens: number }> };

  /** Clear per-report results before a new `report.requested`. */
  resetForReport(reportId: string): void {
    this.currentReportId = reportId;
    this.budget = undefined;
    this.candidates = [];
    this.candidatesSizedForBudget = false;
    this.candidatesVersion = 0;
    this.brokerAnalysis = undefined;
    this.candidateCosts = [];
    this.negotiation = { steps: [] };
    this.portfolio = undefined;
    this.report = undefined;
    this.rejections = [];
    this.reportFacts = new Set();
  }
}
