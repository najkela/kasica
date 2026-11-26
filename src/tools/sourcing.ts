import type { Sourced } from '../types.js';

export const round = (x: number, d = 0) => {
  const f = 10 ** d;
  return Math.round(x * f) / f;
};

/** Root data sources of the inputs (unwrapping earlier `Kasica calc` sources), unique, in order. */
function rootSources(inputs: Sourced<unknown>[]): string[] {
  const out: string[] = [];
  for (const i of inputs) {
    const m = /; data: (.*)$/.exec(i.source);
    const parts = m ? m[1]!.split(' | ') : [i.source];
    for (const p of parts) if (!out.includes(p)) out.push(p);
  }
  return out;
}

/**
 * A number computed by code from sourced inputs. The source names the formula and every root data source, so
 * placeholder markers propagate to anything derived from placeholder data.
 */
export function derived<T>(value: T, formula: string, inputs: Sourced<unknown>[]): Sourced<T> {
  const asOf = inputs.map((i) => i.asOf).sort().at(-1) ?? new Date().toISOString().slice(0, 10);
  return { value, source: `Kasica calc: ${formula}; data: ${rootSources(inputs).join(' | ')}`, asOf };
}

/** A fixed Kasica policy constant, sourced as a rule. */
export function rule<T>(value: T, text: string): Sourced<T> {
  return { value, source: `Kasica rule: ${text}`, asOf: '2026-11-01' };
}
