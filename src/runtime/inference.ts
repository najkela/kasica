import {
  ModelMessageItem,
  OpenAIChatCompletions,
  SemanticEvent,
  supportedModels,
  type InferenceInput,
  type InferenceOutput,
  type InferenceRunner,
} from '@mozaik-ai/core';
import { ERROR_PREFIX } from './events.js';
import type { Mode } from './context.js';

type Env = Record<string, string | undefined>;
type GenerativeModel = (typeof supportedModels)[number];

export const DEFAULT_MAX_LLM_CALLS = 60;

export function resolveMode(argv: string[], env: Env): Mode {
  const flag = argv.find((a) => a.startsWith('--mode='))?.slice('--mode='.length);
  const mode = flag ?? env.KASICA_MODE ?? 'mock';
  if (mode !== 'mock' && mode !== 'live') throw new Error(`Unknown mode "${mode}" (use mock or live)`);
  return mode;
}

export function maxLlmCalls(env: Env): number {
  const n = Number(env.MAX_LLM_CALLS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_LLM_CALLS;
}

export class MaxLlmCallsExceeded extends Error {
  constructor(max: number) {
    super(`MAX_LLM_CALLS exceeded: limit is ${max} LLM calls per process`);
    this.name = 'MaxLlmCallsExceeded';
  }
}

/** Counts LLM calls; throws on call N+1. */
export class LlmCallGuard {
  private count = 0;
  constructor(readonly max: number) {}
  take(): void {
    if (this.count >= this.max) throw new MaxLlmCallsExceeded(this.max);
    this.count += 1;
  }
  get used(): number {
    return this.count;
  }
}

let processGuard: LlmCallGuard | undefined;
/** One guard per process (default 60 calls, `MAX_LLM_CALLS` env overrides). */
export function getProcessGuard(env: Env = process.env): LlmCallGuard {
  processGuard ??= new LlmCallGuard(maxLlmCalls(env));
  return processGuard;
}

function errorOutput(err: unknown): InferenceOutput {
  const msg = err instanceof Error ? err.message : String(err);
  return { items: [ModelMessageItem.rehydrate({ text: `${ERROR_PREFIX} ${msg}` })], tokenUsage: undefined, rowResponse: { error: msg } };
}

/**
 * Wraps a runner with the call guard. Mozaik's loop does not catch runner errors (they would become unhandled
 * rejections), so any error — including the guard's — ends the loop with a `KASICA_ERROR:` model message, which
 * the agent turns into an `agent.error` event.
 */
export class GuardedRunner implements InferenceRunner {
  constructor(
    private readonly inner: InferenceRunner,
    private readonly guard: LlmCallGuard,
  ) {}

  async run(input: InferenceInput): Promise<InferenceOutput> {
    try {
      this.guard.take();
      return await this.inner.run(input);
    } catch (err) {
      return errorOutput(err);
    }
  }

  async *stream(input: InferenceInput): AsyncGenerator<SemanticEvent> {
    yield SemanticEvent.create('inference.output', 'guarded-runner', await this.run(input));
  }
}

/** DeepSeek models via the OpenAI-compatible chat-completions endpoint, configured from env. */
export function deepSeekModels(env: Env): GenerativeModel[] {
  const baseURL = env.OPENAI_BASE_URL;
  if (!baseURL) throw new Error('OPENAI_BASE_URL is not set (expected https://api.deepseek.com)');
  if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not set (DeepSeek key)');
  // Mozaik's chat mapper does not send reasoning_content back on tool turns, so thinking is disabled by default.
  const thinking = env.KASICA_DEEPSEEK_THINKING === 'enabled' ? 'enabled' : 'disabled';
  return supportedModels
    .filter((m) => m.specification.provider === 'deepseek')
    .map((m) => ({
      specification: m.specification,
      endpoint: new OpenAIChatCompletions(undefined, { baseURL, apiKey: env.OPENAI_API_KEY, extraBody: { thinking: { type: thinking } } }),
    }));
}

/** Live runner: resolves the model by name and calls its endpoint. */
export class LiveRunner implements InferenceRunner {
  constructor(readonly models: GenerativeModel[]) {}

  private model(name: string): GenerativeModel {
    const m = this.models.find((x) => x.specification.name === name);
    if (!m) throw new Error(`Unsupported model: ${name}`);
    if (!m.specification.supportsFunctionCalling) throw new Error(`Model ${name} has no function calling`);
    return m;
  }

  async run(input: InferenceInput): Promise<InferenceOutput> {
    return this.model(input.model).endpoint.infer(input);
  }

  async *stream(input: InferenceInput): AsyncGenerator<SemanticEvent> {
    yield* this.model(input.model).endpoint.stream(input) as AsyncGenerator<SemanticEvent>;
  }
}

/** Live runner with the process-wide MAX_LLM_CALLS guard. */
export function createLiveRunner(env: Env = process.env, guard: LlmCallGuard = getProcessGuard(env)): InferenceRunner {
  return new GuardedRunner(new LiveRunner(deepSeekModels(env)), guard);
}
