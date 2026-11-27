import { detectQuestionLang } from '../agents/script.js';
import { randomUUID } from 'node:crypto';
import { join as joinPath } from 'node:path';
import { createHuman, defineRuntime, SemanticEvent, type InferenceRunner } from '@mozaik-ai/core';
import { createBrokersAgent } from '../agents/brokers.js';
import { createBudgetAgent } from '../agents/budget.js';
import { createJudgeAgent } from '../agents/judge.js';
import { createOpportunitiesAgent } from '../agents/opportunities.js';
import { createPortfolioAgent } from '../agents/portfolio.js';
import { loadData, type DataBundle } from '../data/load.js';
import { AppState, type ChatTurn } from '../state.js';
import type { Report } from '../types.js';
import type { KasicaConfig, KasicaContext, Mode } from './context.js';
import { EV } from './events.js';
import { createLiveRunner } from './inference.js';
import { MockInferenceRunner, type MockRunnerOptions } from './mock-runner.js';
import { createObserver, type EventListener } from './observer.js';
import { handler, OnEvent } from './specs.js';

export const DEFAULT_MODELS: KasicaConfig['models'] = {
  budget: 'deepseek-v4-flash',
  opportunities: 'deepseek-v4-flash',
  brokers: 'deepseek-v4-flash',
  portfolio: 'deepseek-v4-flash',
  judge: 'deepseek-v4-pro',
};

export type KasicaOptions = {
  mode?: Mode;
  /** Defaults: mock → MockInferenceRunner; live → DeepSeek runner with the MAX_LLM_CALLS guard. */
  runner?: InferenceRunner;
  mock?: MockRunnerOptions;
  /** Directory for `events-<timestamp>.jsonl`; `null` disables the file. */
  logDir?: string | null;
  config?: Partial<KasicaConfig>;
  data?: DataBundle;
};

export type Kasica = ReturnType<typeof createKasica>;

/** Mozaik Cloud reads keys from `.env`; in mock mode nothing may leave the machine. */
function quietCloud(mode: Mode): void {
  if (mode === 'mock') {
    process.env.MOZAIK_API_KEY = '';
    process.env.MOZAIK_PROJECT_KEY = '';
  }
  const g = globalThis as { __kasicaWarnPatched?: boolean };
  if (!g.__kasicaWarnPatched) {
    g.__kasicaWarnPatched = true;
    const warn = console.warn.bind(console);
    console.warn = (...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].startsWith('mozaik cloud: no API key')) return;
      warn(...args);
    };
  }
}

/** Creates an isolated Kasica session: one Mozaik runtime, five agents, the client and an observer. */
export function createKasica(opts: KasicaOptions = {}) {
  const mode: Mode = opts.mode ?? 'mock';
  quietCloud(mode);
  const config: KasicaConfig = {
    mode,
    models: DEFAULT_MODELS,
    reportTimeoutMs: mode === 'live' ? 180_000 : 10_000,
    chatTimeoutMs: mode === 'live' ? 120_000 : 10_000,
    maxSubmitRetries: 1,
    ...opts.config,
  };
  const mockRunner = mode === 'mock' ? new MockInferenceRunner(opts.mock) : undefined;
  const runner = opts.runner ?? mockRunner ?? createLiveRunner(process.env);

  const api = defineRuntime<AppState>();
  const state = new AppState();
  const data = opts.data ?? loadData();
  api.initializeRuntime({ state, inferenceRunnerConfig: { runner } });

  const ctx: KasicaContext = { api, state, config, data, mockRunner, ids: {}, clock: () => performance.now() };
  state.fx = data.fx;
  state.portfolioEntries = data.portfolio.map((p) => ({ ...p }));

  const listeners = new Set<EventListener>();
  const logFile =
    opts.logDir === null ? undefined : joinPath(opts.logDir ?? 'logs', `events-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  const observer = createObserver({ state, logFile, listeners });

  const reportWaiters = new Map<string, (r: Report) => void>();
  const answerWaiters = new Map<string, (a: string) => void>();
  const client = createHuman({
    name: 'Client',
    capabilities: ['ui'],
    handlers: [
      handler(new OnEvent(EV.reportReady), ({ event }) => {
        const { reportId } = event.payload as { reportId: string };
        const done = reportWaiters.get(reportId);
        if (done && state.report?.id === reportId) {
          reportWaiters.delete(reportId);
          done(state.report);
        }
      }),
      handler(new OnEvent(EV.answerReady), ({ event }) => {
        const { questionId, answer } = event.payload as { questionId: string; answer: string };
        const done = answerWaiters.get(questionId);
        if (done) {
          answerWaiters.delete(questionId);
          done(answer);
        }
      }),
    ],
  });

  // Observer joins first so it sees every membership event.
  api.join(observer);
  api.join(client);
  ctx.ids.observer = observer.getId();
  ctx.ids.client = client.getId();
  const agents = [
    createBudgetAgent(ctx),
    createOpportunitiesAgent(ctx),
    createBrokersAgent(ctx),
    createPortfolioAgent(ctx),
    createJudgeAgent(ctx),
  ];
  for (const a of agents) api.join(a);

  function requestReport(): Promise<Report> {
    const reportId = randomUUID();
    state.resetForReport(reportId);
    const p = new Promise<Report>((resolve) => reportWaiters.set(reportId, resolve));
    api.sendEvent(SemanticEvent.create(EV.reportRequested, client.getId(), { reportId }), client.getId());
    return p;
  }

  /** Publishes `question.asked`; specialists pick it up by domain, agent 5 answers. Returns the answer and its turn. */
  function askDetailed(question: string) {
    const questionId = randomUUID();
    const { lang, cyrillic } = detectQuestionLang(question, state.settings.lang);
    const turn: ChatTurn = { questionId, question, lang, cyrillic, claims: [], partials: [], facts: new Set(), removed: [], askedAt: new Date().toISOString() };
    state.chat.push(turn);
    const p = new Promise<string>((resolve) => answerWaiters.set(questionId, resolve));
    api.sendEvent(SemanticEvent.create(EV.questionAsked, client.getId(), { questionId, question, lang, cyrillic }), client.getId());
    return p.then((answer) => ({ answer, turn }));
  }
  const ask = (question: string) => askDetailed(question).then((r) => r.answer);

  return {
    ctx,
    state,
    logFile,
    requestReport,
    ask,
    askDetailed,
    onEvent(l: EventListener): () => void {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}
