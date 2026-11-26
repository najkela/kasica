import type { Tool } from '@mozaik-ai/core';

/** A pure-code tool: the model chooses when to call it; the numbers come from code. */
export function codeTool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
  fn: (args: any) => unknown,
): Tool {
  return {
    type: 'function',
    name,
    description,
    parameters: { type: 'object', properties, required, additionalProperties: false },
    strict: false,
    invoke: async (args: any) => fn(args ?? {}),
  };
}

export const NO_ARGS = {} as Record<string, unknown>;
