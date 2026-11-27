/**
 * Recording of one real live run (events + agent texts) and its playback without a key.
 * A recording is written once by `npm run demo:live -- --record` and never edited by hand.
 * Playback re-emits the recorded events in their recorded order and timing; it never runs the agents.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentRun, Report, Settings } from '../types.js';
import type { ObservedEvent } from './observer.js';

/** Events the UI does not need (whole contexts / stream chunks). */
const HIDDEN = new Set(['inference.stream', 'message_received.started', 'message_received.completed']);

/**
 * The public form of an event (what the SSE stream sends and what a recording stores): raw tool arguments and
 * outputs are model text that has not been number-checked, so only the tool name is kept.
 */
export function publicEvent(e: ObservedEvent): ObservedEvent | null {
  if (HIDDEN.has(e.type)) return null;
  if (e.type === 'function_call.started') return { ...e, payload: { tool: (e.payload as { tool?: string }).tool } };
  if (e.type === 'function_call.completed' || e.type === 'model.answer') return { ...e, payload: {} };
  if (e.type === 'inference.started') {
    const p = e.payload as { model?: unknown };
    return { ...e, payload: { model: typeof p.model === 'string' ? p.model : undefined } };
  }
  return e;
}

export type RecordedEvent = Omit<ObservedEvent, 'at'> & { t: number };

export type Recording = {
  kind: 'kasica-live-recording';
  recordedAt: string;
  models: string[];
  llm: { calls: number; inputTokens: number; outputTokens: number };
  settings: Settings;
  events: RecordedEvent[];
  report: Report;
  runs: AgentRun[];
  chat: { questionId: string; question: string; answer: string; claims: string[] }[];
};

/** Collects public events with their time offset from the first one. */
export function createRecorder() {
  const events: RecordedEvent[] = [];
  let t0: number | undefined;
  return {
    events,
    listener(e: ObservedEvent) {
      const pub = publicEvent(e);
      if (!pub) return;
      const at = Date.parse(pub.at);
      t0 ??= at;
      const { at: _drop, ...rest } = pub;
      events.push({ ...rest, t: at - t0 });
    },
  };
}

const SECRET = /(sk-[A-Za-z0-9]{8,}|Bearer\s+\S+|authorization|api[_-]?key|x-api-key)/i;

/** Refuse to write or load a recording that contains anything that looks like a key or a request header. */
export function assertNoSecrets(json: string): void {
  const m = SECRET.exec(json);
  if (m) throw new Error(`Recording refused: it contains something that looks like a key or header ("${m[0].slice(0, 12)}…").`);
}

/** The newest recording in `dir` (file names sort by time), or undefined. */
export function loadLatestRecording(dir = 'data/replay'): { file: string; recording: Recording } | undefined {
  if (!existsSync(dir)) return undefined;
  const files = readdirSync(dir).filter((f) => /^live-.*\.json$/.test(f)).sort();
  const file = files.at(-1);
  if (!file) return undefined;
  const text = readFileSync(join(dir, file), 'utf8');
  assertNoSecrets(text);
  const recording = JSON.parse(text) as Recording;
  if (recording.kind !== 'kasica-live-recording') throw new Error(`${file} is not a Kasica live recording`);
  return { file: join(dir, file), recording };
}

/** The recorded events of the report (report.requested … report.ready). */
export function reportWindow(r: Recording): RecordedEvent[] {
  const start = r.events.findIndex((e) => e.type === 'report.requested');
  const end = r.events.findIndex((e) => e.type === 'report.ready');
  return start >= 0 && end >= start ? r.events.slice(start, end + 1) : [];
}

/** The recorded events of one chat question (question.asked … answer.ready). */
export function questionWindow(r: Recording, questionId: string): RecordedEvent[] {
  const has = (e: RecordedEvent) => (e.payload as { questionId?: string } | undefined)?.questionId === questionId;
  const start = r.events.findIndex((e) => e.type === 'question.asked' && has(e));
  const end = r.events.findIndex((e) => e.type === 'answer.ready' && has(e));
  return start >= 0 && end >= start ? r.events.slice(start, end + 1) : [];
}
