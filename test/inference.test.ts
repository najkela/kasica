import { ModelContext, type InferenceInput, type InferenceRunner } from '@mozaik-ai/core';
import { describe, expect, it } from 'vitest';
import {
  deepSeekModels, GuardedRunner, LlmCallGuard, maxLlmCalls, MaxLlmCallsExceeded, resolveMode,
} from '../src/runtime/inference.js';
import { DEFAULT_MODELS } from '../src/runtime/kasica.js';
import { ERROR_PREFIX } from '../src/runtime/events.js';

const input: InferenceInput = { model: 'deepseek-v4-flash', context: ModelContext.create() };
const fake: InferenceRunner & { calls: number } = {
  calls: 0,
  async run() {
    this.calls += 1;
    return { items: [], tokenUsage: undefined, rowResponse: null };
  },
  async *stream() {},
};

describe('cost guard', () => {
  it('allows N calls and throws on call N+1', () => {
    const g = new LlmCallGuard(3);
    g.take();
    g.take();
    g.take();
    expect(() => g.take()).toThrow(MaxLlmCallsExceeded);
    expect(g.used).toBe(3);
  });

  it('defaults to 60 and reads MAX_LLM_CALLS', () => {
    expect(maxLlmCalls({})).toBe(60);
    expect(maxLlmCalls({ MAX_LLM_CALLS: '5' })).toBe(5);
    expect(maxLlmCalls({ MAX_LLM_CALLS: 'abc' })).toBe(60);
  });

  it('GuardedRunner stops calling the model after N and ends the loop with an error message', async () => {
    fake.calls = 0;
    const r = new GuardedRunner(fake, new LlmCallGuard(2));
    await r.run(input);
    await r.run(input);
    const out = await r.run(input);
    expect(fake.calls).toBe(2);
    const item = out.items[0] as unknown as { content: { text: string } };
    expect(item.content.text.startsWith(ERROR_PREFIX)).toBe(true);
    expect(item.content.text).toContain('MAX_LLM_CALLS');
  });
});

describe('inference config', () => {
  it('mode switch: flag beats env, default mock', () => {
    expect(resolveMode([], {})).toBe('mock');
    expect(resolveMode([], { KASICA_MODE: 'live' })).toBe('live');
    expect(resolveMode(['--mode=mock'], { KASICA_MODE: 'live' })).toBe('mock');
    expect(() => resolveMode(['--mode=x'], {})).toThrow();
  });

  it('model per agent: flash for 1–4, pro for 5', () => {
    expect(DEFAULT_MODELS).toEqual({
      budget: 'deepseek-v4-flash', opportunities: 'deepseek-v4-flash', brokers: 'deepseek-v4-flash',
      portfolio: 'deepseek-v4-flash', judge: 'deepseek-v4-pro',
    });
  });

  it('live mode reads OPENAI_BASE_URL and OPENAI_API_KEY', () => {
    const models = deepSeekModels({ OPENAI_BASE_URL: 'https://api.deepseek.com', OPENAI_API_KEY: 'test-key' });
    expect(models.map((m) => m.specification.name)).toEqual(expect.arrayContaining(['deepseek-v4-flash', 'deepseek-v4-pro']));
    const ep = models[0]!.endpoint as unknown as { clientConfig: { baseURL: string } };
    expect(ep.clientConfig.baseURL).toBe('https://api.deepseek.com');
    expect(() => deepSeekModels({ OPENAI_API_KEY: 'x' })).toThrow(/OPENAI_BASE_URL/);
  });
});
