import {
  FunctionCallItem,
  ModelMessageItem,
  SemanticEvent,
  type InferenceInput,
  type InferenceOutput,
  type InferenceRunner,
} from '@mozaik-ai/core';
import { mulberry32 } from './rng.js';

/** What a scripted policy sees of the current loop. */
export type MockView = {
  userMessage: string;
  /** Parsed output of the latest call of each tool in this loop. */
  results: Record<string, any>;
  /** Tool names called so far in this loop, in order. */
  called: string[];
  toolNames: string[];
};
/** `hang` never resolves (tests the judge timeout). */
export type MockStep = { call: string; args?: Record<string, unknown> } | { message: string } | { hang: true };
export type MockPolicy = (view: MockView) => MockStep;

type AnyItem = { type: string; role?: string; name?: string; callId?: string; args?: string; content?: { text: string }; output?: { text: string } };

function parse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Builds the policy view from the context items after the last user message (= the current loop). */
export function viewOf(input: InferenceInput): MockView {
  const items = input.context.getItems() as unknown as AnyItem[];
  let start = 0;
  items.forEach((it, i) => {
    if (it.type === 'message' && it.role === 'user') start = i;
  });
  const userMessage = items[start]?.content?.text ?? '';
  const names = new Map<string, string>();
  const results: Record<string, any> = {};
  const called: string[] = [];
  for (const it of items.slice(start + 1)) {
    if (it.type === 'function_call' && it.callId && it.name) {
      names.set(it.callId, it.name);
      called.push(it.name);
    } else if (it.type === 'function_call_output' && it.callId) {
      const name = names.get(it.callId);
      if (name) results[name] = parse(it.output?.text ?? '');
    }
  }
  return { userMessage, results, called, toolNames: (input.tools ?? []).map((t) => t.name) };
}

/**
 * Helper: call each step once (in order), then finish with a message.
 * A step may be a function of the view so that later args can use earlier results.
 */
export function sequence(
  steps: Array<{ call: string; args?: Record<string, unknown> } | ((v: MockView) => { call: string; args?: Record<string, unknown> })>,
  finalMessage: (v: MockView) => string = () => 'Done.',
): MockPolicy {
  return (view) => {
    if (view.called.length < steps.length) {
      const s = steps[view.called.length]!;
      return typeof s === 'function' ? s(view) : s;
    }
    return { message: finalMessage(view) };
  };
}

export type MockRunnerOptions = { seed?: number; minDelayMs?: number; maxDelayMs?: number };

/**
 * Offline inference runner (implements Mozaik's `InferenceRunner`).
 * It picks a scripted policy by the tools offered in the request (each agent has a unique `submit_*`/`answer_*`
 * tool) and returns scripted tool calls after a small random delay. No network, no keys.
 */
export class MockInferenceRunner implements InferenceRunner {
  private readonly policies = new Map<string, MockPolicy>();
  private readonly rand: () => number;
  private counter = 0;
  readonly minDelayMs: number;
  readonly maxDelayMs: number;

  constructor(opts: MockRunnerOptions = {}) {
    this.rand = mulberry32(opts.seed ?? 42);
    this.minDelayMs = opts.minDelayMs ?? 5;
    this.maxDelayMs = opts.maxDelayMs ?? 30;
  }

  /** Register a policy keyed by a tool name that identifies the agent/purpose. */
  register(keyToolName: string, policy: MockPolicy): void {
    this.policies.set(keyToolName, policy);
  }

  async run(input: InferenceInput): Promise<InferenceOutput> {
    const delay = this.minDelayMs + this.rand() * (this.maxDelayMs - this.minDelayMs);
    await new Promise((r) => setTimeout(r, delay));
    const view = viewOf(input);
    const key = view.toolNames.find((n) => this.policies.has(n));
    const step: MockStep = key ? this.policies.get(key)!(view) : { message: 'Mock: no policy for this request.' };
    if ('hang' in step) return new Promise<InferenceOutput>(() => {});
    if ('call' in step) {
      const item = FunctionCallItem.rehydrate({
        callId: `mock_${++this.counter}`,
        name: step.call,
        args: JSON.stringify(step.args ?? {}),
      });
      return { items: [item], tokenUsage: undefined, rowResponse: { mock: true } };
    }
    return { items: [ModelMessageItem.rehydrate({ text: step.message })], tokenUsage: undefined, rowResponse: { mock: true } };
  }

  async *stream(input: InferenceInput): AsyncGenerator<SemanticEvent> {
    const output = await this.run(input);
    yield SemanticEvent.create('inference.output', 'mock-runner', output);
  }
}
