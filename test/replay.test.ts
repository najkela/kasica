import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { createKasica } from '../src/runtime/kasica.js';
import { assertNoSecrets, createRecorder, reportWindow, type Recording } from '../src/runtime/replay.js';
import { fixtureData } from './fixture-data.js';

// A recording built in memory from a mock run with the same recorder demo:live --record uses (never written to data/).
let recording: Recording;
let base = '';
let close: () => void;

beforeAll(async () => {
  const k = createKasica({ logDir: null, data: fixtureData() });
  const rec = createRecorder();
  k.onEvent(rec.listener);
  const report = await k.requestReport();
  await k.ask('Koliko sam potrošio na zabavu?');
  recording = {
    kind: 'kasica-live-recording',
    recordedAt: '2026-11-27T21:00:00.000Z',
    models: ['deepseek-v4-flash', 'deepseek-v4-pro'],
    llm: { calls: 1, inputTokens: 1, outputTokens: 1 },
    settings: { ...k.state.settings },
    events: rec.events,
    report,
    runs: k.state.agentRuns,
    chat: k.state.chat.map((t) => ({ questionId: t.questionId, question: t.question, answer: t.answer!, claims: t.claims })),
  };
  // The replay server has its own (mock) runtime only for data/settings; it must never run agents.
  const local = createKasica({ logDir: null, data: fixtureData() });
  const server = createApp(local, { mode: 'replay', staticDir: 'dist/web', replay: { file: 'data/replay/live-test.json', recording, speed: 50 } }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => {
    server.closeAllConnections();
    server.close();
  };
});
afterAll(() => close());

describe('replay of a recorded live run', () => {
  it('a recording keeps only public events (no raw tool arguments) and refuses anything that looks like a key', () => {
    expect(reportWindow(recording)[0]!.type).toBe('report.requested');
    expect(reportWindow(recording).at(-1)!.type).toBe('report.ready');
    const call = recording.events.find((e) => e.type === 'function_call.started')!;
    expect(Object.keys(call.payload as object)).toEqual(['tool']);
    expect(() => assertNoSecrets(JSON.stringify(recording))).not.toThrow();
    expect(() => assertNoSecrets(['{"h":"Author', 'ization: Bea', 'rer abc"}'].join(''))).toThrow(/refused/);
    expect(() => assertNoSecrets(['{"k":"s', 'k-0123456789abcdef"}'].join(''))).toThrow(/refused/);
  });

  it('plays the recorded events over SSE (marked as replay) and returns the recorded report', async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/events`, { signal: ctrl.signal });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const report = fetch(`${base}/api/report`, { method: 'POST' }).then((r) => r.json());
    while (!buf.includes('"report.ready"')) buf += dec.decode((await reader.read()).value, { stream: true });
    ctrl.abort();
    const hello = JSON.parse(/event: hello\ndata: (.*)/.exec(buf)![1]!);
    expect(hello.mode).toBe('replay');
    expect(hello.replay).toMatchObject({ recordedAt: '2026-11-27T21:00:00.000Z', models: ['deepseek-v4-flash', 'deepseek-v4-pro'] });
    expect(buf).toMatch(/"replay":true/);
    const body = await report;
    expect(body.report.id).toBe(recording.report.id);
    expect(body.report.cards).toHaveLength(5);
  });

  it('chat: recorded questions get the recorded answer; anything else says it is a recording', async () => {
    const post = (question: string) =>
      fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }) }).then((r) => r.json());
    const hit = await post('Koliko sam potrošio na zabavu?');
    expect(hit.answer).toBe(recording.chat[0]!.answer);
    const miss = await post('Nešto sasvim drugo?');
    expect(miss.answer).toMatch(/^Ovo je snimak live pokretanja, pa Kasica može da pusti samo snimljena pitanja: „Koliko sam potrošio na zabavu\?”/);
  });
});
