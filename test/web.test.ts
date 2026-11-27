import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { loadData } from '../src/data/load.js';
import { createKasica } from '../src/runtime/kasica.js';

let base = '';
let close: () => void;

beforeAll(async () => {
  const k = createKasica({ logDir: null, data: loadData({ market: 'fixture' }) });
  const server = createApp(k, { mode: 'mock', staticDir: 'dist/web' }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => {
    server.closeAllConnections();
    server.close();
  };
});
afterAll(() => close());

/** Reads SSE frames from /api/events until `until` returns true. */
async function readSse(until: (events: { event: string; data: any }[]) => boolean, during?: () => Promise<unknown>) {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/events`, { signal: ctrl.signal });
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const events: { event: string; data: any }[] = [];
  let buf = '';
  const pending = during?.();
  while (!until(events)) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = /^event: (.*)$/m.exec(frame)?.[1];
      const data = /^data: (.*)$/m.exec(frame)?.[1];
      if (ev && data) events.push({ event: ev, data: JSON.parse(data) });
    }
  }
  await pending;
  ctrl.abort();
  return events;
}

describe('web server (mock mode)', () => {
  it('serves the raw data files and the free-capital summary', async () => {
    for (const f of ['avatar.json', 'prices.json', 'statement.json', 'brokers.json', 'fx.json', 'portfolio.json', 'market-snapshot/_meta.json']) {
      const res = await fetch(`${base}/data/${f}`);
      expect(res.status, f).toBe(200);
      await res.json();
    }
    const sum = (await (await fetch(`${base}/api/summary`)).json()) as any;
    expect(sum.currency).toBe('RSD');
    expect(typeof sum.freeCapital.value).toBe('number');
    expect(sum.freeCapital.source).toContain('Kasica calc');
    expect(sum.freeCapital.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('GET / returns 200', async () => {
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Kasica');
  });

  it('POST /api/report returns 5 cards while SSE streams agent events', async () => {
    let body: any;
    const events = await readSse(
      (ev) => ev.some((e) => e.event === 'agent' && e.data.type === 'report.ready'),
      async () => {
        const res = await fetch(`${base}/api/report`, { method: 'POST' });
        expect(res.status).toBe(200);
        body = await res.json();
      },
    );
    expect(events[0]!.event).toBe('hello');
    const types = events.filter((e) => e.event === 'agent').map((e) => e.data.type);
    expect(types).toEqual(expect.arrayContaining(['report.requested', 'agent.started', 'budget.ready', 'function_call.started', 'report.ready']));
    expect(types).not.toContain('inference.stream');
    expect(body.report.cards).toHaveLength(5);
    expect(body.runs.map((r: { agent: string }) => r.agent).sort()).toEqual(['brokers', 'budget', 'judge', 'opportunities', 'portfolio']);
  });

  it('settings: GET/PUT with validation; report follows the chosen language and currencies', async () => {
    expect(await (await fetch(`${base}/api/settings`)).json()).toEqual({ lang: 'sr', livingCurrency: 'RSD', investCurrency: 'USD' });
    const bad = await fetch(`${base}/api/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ livingCurrency: 'GBP' }) });
    expect(bad.status).toBe(400);
    const ok = await fetch(`${base}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang: 'en', livingCurrency: 'EUR', investCurrency: 'RSD' }),
    });
    expect(await ok.json()).toEqual({ lang: 'en', livingCurrency: 'EUR', investCurrency: 'RSD' });
    const r = await (await fetch(`${base}/api/report`, { method: 'POST' })).json();
    expect(r.report.cards[0].headline).toMatch(/EUR of free capital/);
    expect(r.report.cards[3].details[0].unit).toBe('RSD');
    await fetch(`${base}/api/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: 'sr', livingCurrency: 'RSD', investCurrency: 'USD' }) });
  });

  it('invalid JSON → 400 with a short message, no stack trace', async () => {
    for (const path of ['/api/chat', '/api/portfolio', '/api/settings']) {
      const res = await fetch(`${base}${path}`, { method: path === '/api/settings' ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"question": oops' });
      expect(res.status, path).toBe(400);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: 'invalid JSON' });
      expect(text).not.toMatch(/at |node_modules|SyntaxError/);
    }
  });

  it('POST /api/chat answers through the agents', async () => {
    const res = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: 'Kakav je moj portfolio?' }) });
    const body = await res.json();
    expect(body.claimedBy).toEqual(['portfolio']);
    expect(body.answer).toMatch(/^Sa portfolijom ste u (plusu|minusu) .* USD/);
    expect((await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
  });

  it('POST /api/portfolio adds a client purchase with a client-input source', async () => {
    const res = await fetch(`${base}/api/portfolio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: 'ko', qty: 5, price: 70.5, date: '2026-10-01' }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    const last = body.positions.at(-1);
    expect(last).toMatchObject({ symbol: 'KO', demo: false, buyDate: '2026-10-01' });
    expect(last.buyPrice).toEqual({ value: 70.5, source: 'client input, 2026-10-01', asOf: '2026-10-01' });
    const bad = await fetch(`${base}/api/portfolio`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol: 'KO', qty: -1, price: 1, date: '2026-10-01' }) });
    expect(bad.status).toBe(400);
    const r = await (await fetch(`${base}/api/report`, { method: 'POST' })).json();
    expect(r.report.cards[3].details.some((d: { label: string }) => d.label.startsWith('KO —'))).toBe(true);
    expect(r.report.cards[3].details.filter((d: { label: string }) => /^KO/.test(d.label)).length).toBeGreaterThanOrEqual(10);
  });
});
