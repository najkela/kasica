import { defineRuntime, SemanticEvent } from '@mozaik-ai/core';
import type { AppState } from '../state.js';
import type { AgentKey } from '../types.js';
import type { MockInferenceRunner } from './mock-runner.js';
import type { DataBundle } from '../data/load.js';

export type KasicaApi = ReturnType<typeof defineRuntime<AppState>>;
export type Mode = 'mock' | 'live';

export type KasicaConfig = {
  mode: Mode;
  models: Record<AgentKey, string>;
  reportTimeoutMs: number;
  chatTimeoutMs: number;
  /** Max nudges when a model ends its loop without calling its submit tool. */
  maxSubmitRetries: number;
};

export type KasicaContext = {
  api: KasicaApi;
  state: AppState;
  config: KasicaConfig;
  data: DataBundle;
  mockRunner?: MockInferenceRunner;
  ids: Partial<Record<AgentKey | 'client' | 'observer', string>>;
  /** High-resolution clock for start/finish bookkeeping. */
  clock: () => number;
};

export function publish(ctx: KasicaContext, producerId: string, type: string, payload: object): void {
  ctx.api.sendEvent(SemanticEvent.create(type, producerId, payload), producerId);
}

export function markStart(ctx: KasicaContext, agent: AgentKey, reportId: string): void {
  ctx.state.agentRuns.push({ agent, reportId, startedAt: ctx.clock() });
}

export function markFinish(ctx: KasicaContext, agent: AgentKey, reportId: string): void {
  const run = ctx.state.agentRuns.find((r) => r.agent === agent && r.reportId === reportId && r.finishedAt === undefined);
  if (run) run.finishedAt = ctx.clock();
}

export function runOf(ctx: KasicaContext, agent: AgentKey, reportId: string) {
  return ctx.state.agentRuns.find((r) => r.agent === agent && r.reportId === reportId);
}
