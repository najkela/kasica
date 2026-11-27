/** Custom domain events published on the Mozaik bus (all carry `reportId` or `questionId`). */
export const EV = {
  reportRequested: 'report.requested',
  budgetReady: 'budget.ready',
  candidatesReady: 'candidates.ready',
  brokersReady: 'brokers.ready',
  portfolioReady: 'portfolio.ready',
  candidateRejected: 'candidate.rejected',
  /** Agent 2 answers a rejection with a new proposal (larger amount or another candidate). */
  candidatesRevised: 'candidates.revised',
  /** Agent 2 closes the negotiation: a proposal passed both checks, or nothing passes. */
  candidatesSettled: 'candidates.settled',
  reportReady: 'report.ready',
  reportTimeout: 'report.timeout',
  agentStarted: 'agent.started',
  agentError: 'agent.error',
  questionAsked: 'question.asked',
  questionClaimed: 'question.claimed',
  answerPartial: 'answer.partial',
  answerReady: 'answer.ready',
  unsourcedRemoved: 'source_check.removed',
} as const;

export const READY_EVENTS = {
  budget: EV.budgetReady,
  opportunities: EV.candidatesReady,
  brokers: EV.brokersReady,
  portfolio: EV.portfolioReady,
} as const;

export type ReportRequestedPayload = { reportId: string };
export type ReadyPayload = { reportId: string; agent: string; sizedForBudget?: boolean };

/** Prefix of the model message a loop ends with when inference failed (see GuardedRunner). */
export const ERROR_PREFIX = 'KASICA_ERROR:';
