import type { AgentRun, Currency, Lang, Report, Settings } from '../../src/types';

export type { AgentRun, Currency, Lang, Report, Settings };
export type ReplayInfo = { recordedAt: string; models: string[]; llm: { calls: number; inputTokens: number; outputTokens: number }; lang: string; file: string; questions: string[] };
export type SourcedNum = { value: number; source: string; asOf: string };
export type Summary = { currency: Currency; freeCapital: SourcedNum; balance: SourcedNum; projectedBalance: SourcedNum; buffer: SourcedNum; asOf: string };
export type AgentEvent = { type: string; producer: string; producerId: string; at: string; payload: any };
export type PortfolioEntry = { symbol: string; demo: boolean; qty: { value: number }; buyPrice: { value: number }; buyDate: string };

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? res.statusText);
  return (await res.json()) as T;
}

export const api = {
  summary: () => fetch('/api/summary').then((r) => json<Summary>(r)),
  dataFile: <T,>(path: string) => fetch(`/data/${path}`).then((r) => json<T>(r)),
  settings: () => fetch('/api/settings').then((r) => json<Settings>(r)),
  saveSettings: (s: Partial<Settings>) =>
    fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s) }).then((r) => json<Settings>(r)),
  report: () => fetch('/api/report', { method: 'POST' }).then((r) => json<{ report: Report; runs: AgentRun[] }>(r)),
  chat: (question: string) =>
    fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }) }).then((r) =>
      json<{ answer: string; claimedBy: string[]; removed: string[] }>(r),
    ),
  portfolio: () => fetch('/api/portfolio').then((r) => json<{ positions: PortfolioEntry[]; symbols: string[] }>(r)),
  addPurchase: (p: { symbol: string; qty: number; price: number; date: string }) =>
    fetch('/api/portfolio', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) }).then((r) =>
      json<{ positions: PortfolioEntry[]; priced: boolean }>(r),
    ),
};
