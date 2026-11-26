import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHuman, type Human, type SemanticEvent } from '@mozaik-ai/core';
import type { AppState } from '../state.js';
import { AnyEvent, handler } from './specs.js';

export type ObservedEvent = {
  type: string;
  producerId: string;
  producer: string;
  at: string;
  payload: unknown;
};
export type EventListener = (e: ObservedEvent) => void;

const QUIET = new Set(['inference.stream', 'message_received.started', 'message_received.completed']);

function truncate(s: string, n = 400): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/** Loop events carry whole contexts; keep the log readable and JSON-safe. */
export function summarizePayload(event: SemanticEvent): unknown {
  const p = event.payload as any;
  switch (event.type) {
    case 'inference.started':
      return { loopId: p?.loopId, model: p?.model, contextItems: p?.context?.items?.length };
    case 'inference.completed':
      return {
        loopId: p?.loopId,
        tokenUsage: p?.tokenUsage,
        items: (p?.items ?? []).map((i: any) => (i.type === 'function_call' ? `call:${i.name}` : i.type)),
      };
    case 'function_call.started':
      return { loopId: p?.loopId, tool: p?.call?.name, args: truncate(String(p?.call?.args ?? '')) };
    case 'function_call.completed':
      return { loopId: p?.loopId, callId: p?.callId, output: truncate(String(p?.output?.text ?? '')) };
    case 'model.answer':
      return { loopId: p?.loopId, text: truncate(String(p?.answer?.content?.text ?? ''), 1000) };
    case 'message_received.started':
      return { loopId: p?.loopId, content: truncate(String(p?.content ?? '')) };
    case 'message_received.completed':
    case 'interception.started':
    case 'interception.finished':
      return { loopId: p?.loopId };
    case 'participant.joined':
    case 'participant.left':
      return { name: p?.name, role: p?.role };
    default:
      try {
        return JSON.parse(JSON.stringify(p));
      } catch {
        return String(p);
      }
  }
}

function timelineDetail(e: ObservedEvent): string | undefined {
  const p = e.payload as any;
  if (e.type === 'function_call.started') return p?.tool;
  if (e.type === 'candidate.rejected') return `${p?.symbol} by ${p?.by}`;
  if (e.type === 'agent.error') return p?.reason;
  if (e.type === 'report.timeout') return `missing: ${(p?.missing ?? []).join(', ')}`;
  return undefined;
}

/**
 * Observer participant: reacts to every event, never calls runLoop/sendMessage.
 * Writes JSONL to `logFile`, appends to `state.timeline`, and feeds listeners (the web SSE stream).
 */
export function createObserver(opts: { state: AppState; logFile?: string; listeners: Set<EventListener> }): Human {
  const { state, logFile, listeners } = opts;
  if (logFile) mkdirSync(dirname(logFile), { recursive: true });
  const loopModels = new Map<string, string>();
  return createHuman({
    name: 'Observer',
    capabilities: ['observe'],
    handlers: [
      handler(new AnyEvent(), ({ event }) => {
        const producer = state.getParticipant(event.producerId)?.getManifest().name ?? event.producerId;
        const observed: ObservedEvent = {
          type: event.type,
          producerId: event.producerId,
          producer,
          at: event.occurredAt.toISOString(),
          payload: summarizePayload(event),
        };
        if (event.type === 'inference.started') {
          const p = event.payload as { loopId?: string; model?: string };
          if (p.loopId && p.model) loopModels.set(p.loopId, p.model);
        }
        if (event.type === 'inference.completed') {
          const p = event.payload as { loopId?: string; tokenUsage?: { inputTokens?: number; outputTokens?: number } };
          const u = p.tokenUsage;
          const model = (p.loopId && loopModels.get(p.loopId)) || 'unknown';
          const m = (state.llm.byModel[model] ??= { calls: 0, inputTokens: 0, outputTokens: 0 });
          for (const t of [state.llm, m]) {
            t.calls += 1;
            t.inputTokens += u?.inputTokens ?? 0;
            t.outputTokens += u?.outputTokens ?? 0;
          }
        }
        if (logFile) appendFileSync(logFile, `${JSON.stringify(observed)}\n`);
        if (!QUIET.has(event.type)) {
          state.timeline.push({ agent: producer, event: event.type, at: observed.at, detail: timelineDetail(observed) });
        }
        for (const l of listeners) {
          try {
            l(observed);
          } catch {
            /* a broken listener must not break the bus */
          }
        }
      }),
    ],
  });
}
