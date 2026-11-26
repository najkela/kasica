import { describe, expect, it } from 'vitest';
import { defineRuntime, RuntimeState } from '@mozaik-ai/core';

describe('setup', () => {
  it('imports the Mozaik v4 runtime API', () => {
    class S extends RuntimeState {}
    const api = defineRuntime<S>();
    expect(typeof api.runLoop).toBe('function');
    expect(typeof api.sendEvent).toBe('function');
  });
});
