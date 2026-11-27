import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import express, { type Express, type Request, type RequestHandler, type Response } from 'express';
import { SYMBOLS } from '../src/data/market.js';
import { budgetInput } from '../src/agents/budget.js';
import { convert } from '../src/tools/allocation.js';
import { projectedFreeCapital } from '../src/tools/budget.js';
import type { Kasica } from '../src/runtime/kasica.js';
import type { ObservedEvent } from '../src/runtime/observer.js';
import { normalize } from '../src/agents/intent.js';
import { publicEvent, questionWindow, reportWindow, type RecordedEvent, type Recording } from '../src/runtime/replay.js';
import type { Currency, Lang, Report } from '../src/types.js';

const CURRENCIES: Currency[] = ['RSD', 'USD', 'EUR'];
const LANGS: Lang[] = ['sr', 'en'];

export type AppOptions = {
  staticDir?: string;
  mode: string;
  devMiddleware?: RequestHandler;
  dataDir?: string;
  /** Replay mode: play this recorded live run instead of running the agents. */
  replay?: { file: string; recording: Recording; speed?: number };
};

export function createApp(k: Kasica, opts: AppOptions): Express {
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  let inFlight: Promise<Report> | undefined;
  const replayListeners = new Set<(e: ObservedEvent) => void>();
  const rec = opts.replay?.recording;
  const replayInfo = rec && {
    recordedAt: rec.recordedAt,
    models: rec.models,
    llm: rec.llm,
    lang: rec.settings.lang,
    file: opts.replay!.file.replace(/^.*data\//, 'data/'),
    questions: rec.chat.map((c) => c.question),
  };
  /** Re-emit recorded events with their recorded spacing (never runs the agents). */
  const play = (events: RecordedEvent[]) =>
    new Promise<void>((done) => {
      if (!events.length) return done();
      const speed = opts.replay?.speed ?? 1;
      const t0 = events[0]!.t;
      const start = Date.now();
      events.forEach((e, i) => {
        const offset = (e.t - t0) / speed;
        setTimeout(() => {
          const { t: _t, ...rest } = e;
          const out = { ...rest, at: new Date(start + offset).toISOString(), replay: true } as ObservedEvent;
          for (const l of replayListeners) l(out);
          if (i === events.length - 1) done();
        }, offset);
      });
    });

  app.get('/api/health', (_req, res) => res.json({ ok: true, mode: opts.mode, market: k.ctx.data.marketKind }));

  // Free capital this month, computed by the same pure tool agent 1 uses (no LLM), in the living currency.
  app.get('/api/summary', (_req, res) => {
    const f = projectedFreeCapital(budgetInput(k.ctx));
    const cur = k.state.settings.livingCurrency;
    const conv = (x: typeof f.freeCapital) => convert(x, 'RSD', cur, k.state.fx);
    res.json({
      currency: cur,
      freeCapital: conv(f.freeCapital),
      balance: conv(f.balance),
      projectedBalance: conv(f.projectedBalance),
      buffer: conv(f.buffer),
      asOf: f.freeCapital.asOf,
    });
  });

  // Raw data files (synthetic / placeholder / public), so anyone can inspect every number the agents use.
  const dataDir = resolve(opts.dataDir ?? 'data');
  app.use('/data', express.static(dataDir, { index: false, dotfiles: 'deny' }));

  app.get('/api/settings', (_req, res) => res.json(k.state.settings));
  app.put('/api/settings', (req: Request, res: Response) => {
    const b = (req.body ?? {}) as Partial<typeof k.state.settings>;
    if (b.lang !== undefined && !LANGS.includes(b.lang)) return void res.status(400).json({ error: 'lang must be sr or en' });
    for (const key of ['livingCurrency', 'investCurrency'] as const) {
      if (b[key] !== undefined && !CURRENCIES.includes(b[key]!)) return void res.status(400).json({ error: `${key} must be RSD, USD or EUR` });
    }
    Object.assign(k.state.settings, {
      ...(b.lang ? { lang: b.lang } : {}),
      ...(b.livingCurrency ? { livingCurrency: b.livingCurrency } : {}),
      ...(b.investCurrency ? { investCurrency: b.investCurrency } : {}),
    });
    res.json(k.state.settings);
  });

  app.post('/api/report', async (_req, res) => {
    if (rec) {
      inFlight ??= play(reportWindow(rec))
        .then(() => rec.report)
        .finally(() => {
          inFlight = undefined;
        });
      const report = await inFlight;
      return void res.json({ report, runs: rec.runs, settings: rec.settings, replay: replayInfo });
    }
    try {
      inFlight ??= k.requestReport().finally(() => {
        inFlight = undefined;
      });
      const report = await inFlight;
      const runs = k.state.agentRuns.filter((r) => r.reportId === report.id);
      res.json({ report, runs, timeline: k.state.timeline.slice(-200), settings: k.state.settings });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.post('/api/chat', async (req, res) => {
    const question = String((req.body as { question?: unknown })?.question ?? '').trim();
    if (!question) return void res.status(400).json({ error: 'question is required' });
    if (question.length > 500) return void res.status(400).json({ error: 'question too long' });
    if (rec) {
      // Only the recorded questions have recorded answers; nothing new is generated in replay mode.
      const hit = rec.chat.find((c) => normalize(c.question).replace(/[^\p{L}\p{N}]/gu, '') === normalize(question).replace(/[^\p{L}\p{N}]/gu, ''));
      if (!hit) {
        const sr = k.state.settings.lang === 'sr';
        const list = rec.chat.map((c) => `„${c.question}”`).join(', ');
        return void res.json({
          answer: sr
            ? `Ovo je snimak live pokretanja, pa Kasica može da pusti samo snimljena pitanja: ${list}. Za nova pitanja pokrenite mock ili live režim.`
            : `This is a recording of a live run, so Kasica can only play the recorded questions: ${list}. For new questions run mock or live mode.`,
          claimedBy: [],
          removed: [],
          replay: true,
        });
      }
      await play(questionWindow(rec, hit.questionId));
      return void res.json({ answer: hit.answer, claimedBy: hit.claims, removed: [], replay: true });
    }
    const { answer, turn } = await k.askDetailed(question);
    res.json({ answer, claimedBy: turn.claims, removed: turn.removed });
  });

  app.get('/api/portfolio', (_req, res) => res.json({ positions: k.state.portfolioEntries, symbols: SYMBOLS }));
  app.post('/api/portfolio', (req, res) => {
    const b = (req.body ?? {}) as { symbol?: string; qty?: number; price?: number; date?: string };
    const symbol = String(b.symbol ?? '').toUpperCase().trim();
    const qty = Number(b.qty);
    const price = Number(b.price);
    const date = String(b.date ?? '');
    if (!/^[A-Z.]{1,6}$/.test(symbol)) return void res.status(400).json({ error: 'symbol' });
    if (!(qty > 0) || !(price > 0)) return void res.status(400).json({ error: 'qty and price must be positive' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > new Date().toISOString().slice(0, 10)) return void res.status(400).json({ error: 'date' });
    const source = `client input, ${date}`;
    k.state.portfolioEntries.push({
      symbol,
      demo: false,
      qty: { value: qty, source, asOf: date },
      buyPrice: { value: price, source, asOf: date },
      buyDate: date,
    });
    res.status(201).json({ positions: k.state.portfolioEntries, priced: Boolean(k.ctx.data.market[symbol]) });
  });

  app.get('/api/events', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const send = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    send('hello', {
      mode: opts.mode,
      market: k.ctx.data.marketKind,
      participants: k.state.getParticipants().map((p) => p.getManifest().name),
      ...(replayInfo ? { replay: replayInfo } : {}),
    });
    const forward = (e: ObservedEvent) => {
      const pub = publicEvent(e);
      if (pub) send('agent', pub);
    };
    // In replay mode only the recording is streamed; the local (mock) runtime only serves data and settings.
    const off = rec ? () => undefined : k.onEvent(forward);
    replayListeners.add(forward);
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.on('close', () => {
      clearInterval(ping);
      off();
      replayListeners.delete(forward);
    });
  });

  // Bad request bodies get a short message, never a stack trace.
  app.use((err: unknown, _req: Request, res: Response, next: (e?: unknown) => void) => {
    if (res.headersSent) return next(err);
    const e = err as { type?: string; status?: number };
    if (e?.type === 'entity.parse.failed') return void res.status(400).json({ error: 'invalid JSON' });
    if (e?.type === 'entity.too.large') return void res.status(413).json({ error: 'request too large' });
    if (e?.status && e.status >= 400 && e.status < 500) return void res.status(e.status).json({ error: 'bad request' });
    res.status(500).json({ error: 'internal error' });
  });

  const dir = opts.staticDir ? resolve(opts.staticDir) : undefined;
  if (opts.devMiddleware) {
    app.use(opts.devMiddleware);
  } else if (dir && existsSync(join(dir, 'index.html'))) {
    app.use(express.static(dir));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(join(dir, 'index.html')));
  } else {
    app.get('/', (_req, res) =>
      res
        .type('html')
        .send('<!doctype html><title>Kasica</title><h1>Kasica</h1><p>UI not built yet — run <code>npm run build</code>, or <code>npm run dev</code>.</p>'),
    );
  }
  return app;
}
