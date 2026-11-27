/**
 * CLI demo. `npm run demo:mock` (offline, scripted inference) · `npm run demo:live` (DeepSeek, costs money, max 5 runs/day).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DISCLAIMER } from '../src/disclaimer.js';
import { fmt } from '../src/format.js';
import { resolveMode } from '../src/runtime/inference.js';
import { createKasica } from '../src/runtime/kasica.js';
import { assertNoSecrets, createRecorder, type Recording } from '../src/runtime/replay.js';
import type { AgentRun, Lang, ReportCard } from '../src/types.js';

const MAX_LIVE_RUNS_PER_DAY = 5;
const LIVE_RUNS_FILE = 'logs/live-runs.json';
/** Rough DeepSeek list prices (USD per 1M tokens). Check https://api-docs.deepseek.com/quick_start/pricing. */
const PRICE_PER_M: Record<string, { in: number; out: number }> = {
  'deepseek-v4-flash': { in: Number(process.env.KASICA_PRICE_FLASH_IN ?? 0.3), out: Number(process.env.KASICA_PRICE_FLASH_OUT ?? 1.2) },
  'deepseek-v4-pro': { in: Number(process.env.KASICA_PRICE_PRO_IN ?? 0.6), out: Number(process.env.KASICA_PRICE_PRO_OUT ?? 2.4) },
};

const c = {
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
};

function guardLiveRuns(): number {
  mkdirSync('logs', { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  const runs = existsSync(LIVE_RUNS_FILE) ? (JSON.parse(readFileSync(LIVE_RUNS_FILE, 'utf8')) as Record<string, number>) : {};
  const n = runs[today] ?? 0;
  if (n >= MAX_LIVE_RUNS_PER_DAY) {
    console.error(`Refusing: already ${n} live runs today (limit ${MAX_LIVE_RUNS_PER_DAY}). Use npm run demo:mock.`);
    process.exit(1);
  }
  runs[today] = n + 1;
  writeFileSync(LIVE_RUNS_FILE, `${JSON.stringify(runs, null, 2)}\n`);
  return n + 1;
}

function printCard(card: ReportCard, lang: Lang, i: number): void {
  console.log(`\n${c.bold(`${i + 1}. ${card.title}`)}${card.missing ? c.yellow('  [missing]') : ''}`);
  console.log(`   ${card.headline}`);
  if (card.comment) console.log(`   ${c.cyan(card.comment)}`);
  if (card.placeholderWarning) console.log(`   ${c.yellow(card.placeholderWarning)}`);
  const shown = card.details.slice(0, 8);
  for (const d of shown) {
    const v =
      typeof d.value === 'number'
        ? fmt(d.value, lang)
        : typeof d.value === 'boolean'
          ? (d.value ? (lang === 'sr' ? 'da' : 'yes') : lang === 'sr' ? 'ne' : 'no')
          : d.value === null
            ? (lang === 'sr' ? 'nije objavljeno' : 'not published')
            : String(d.value);
    const src = d.source ? c.dim(`  ← ${d.source.length > 90 ? `${d.source.slice(0, 87)}…` : d.source}${d.asOf ? ` (${d.asOf})` : ''}`) : '';
    console.log(`   • ${d.label}: ${v}${d.unit && d.value !== null ? ` ${d.unit}` : ''}${src}`);
  }
  if (card.details.length > shown.length) console.log(c.dim(`   … ${card.details.length - shown.length} more lines in "view details"`));
}

function gantt(runs: AgentRun[]): void {
  const t0 = Math.min(...runs.map((r) => r.startedAt));
  const t1 = Math.max(...runs.map((r) => r.finishedAt ?? r.startedAt));
  const width = 48;
  const scale = (t: number) => Math.round(((t - t0) / Math.max(1, t1 - t0)) * width);
  console.log(c.bold('\nAgent activity (each row = one agent loop; overlap = parallel work)'));
  for (const r of runs) {
    const a = scale(r.startedAt);
    const b = Math.max(a + 1, scale(r.finishedAt ?? r.startedAt));
    const bar = ' '.repeat(a) + '█'.repeat(b - a) + ' '.repeat(Math.max(0, width - b));
    const ms = r.finishedAt !== undefined ? `${Math.round(r.startedAt - t0)}–${Math.round(r.finishedAt - t0)} ms` : 'did not finish';
    console.log(`  ${r.agent.padEnd(13)} |${r.agent === 'judge' ? c.cyan(bar) : c.green(bar)}| ${c.dim(ms)}`);
  }
}

async function main(): Promise<void> {
  const mode = resolveMode(process.argv.slice(2), process.env);
  if (mode === 'live') {
    try {
      process.loadEnvFile('.env');
    } catch {
      /* rely on the environment */
    }
    const key = process.env.OPENAI_API_KEY;
    if (!key || key.includes('your-deepseek') || !process.env.OPENAI_BASE_URL) {
      console.error('Live mode needs OPENAI_API_KEY (DeepSeek key) and OPENAI_BASE_URL=https://api.deepseek.com in .env. Nothing was called.');
      process.exit(2);
    }
    const n = guardLiveRuns();
    console.log(c.yellow(`LIVE mode (DeepSeek) — run ${n}/${MAX_LIVE_RUNS_PER_DAY} today, MAX_LLM_CALLS=${process.env.MAX_LLM_CALLS ?? 60}`));
  } else {
    console.log(c.dim('MOCK mode — scripted inference, no network, no keys.'));
  }
  const k = createKasica({ mode, mock: { seed: 11, minDelayMs: 60, maxDelayMs: 260 } });
  const lang = k.state.settings.lang;
  console.log(c.dim(`market data: ${k.ctx.data.marketKind} · event log: ${k.logFile}`));
  // --record (live only): keep the public events and agent texts of this run for keyless playback (data/replay/).
  const record = process.argv.includes('--record');
  if (record && mode !== 'live') throw new Error('--record only records a real live run (use with demo:live)');
  const recorder = createRecorder();
  if (record) k.onEvent(recorder.listener);

  const t = Date.now();
  const report = await k.requestReport();
  console.log(c.bold(`\n=== Kasica — izveštaj / report (${Date.now() - t} ms) ===`));
  report.cards.forEach((card, i) => printCard(card, lang, i));

  const runs = k.state.agentRuns.filter((r) => r.reportId === report.id);
  gantt(runs);
  const specialists = runs.filter((r) => r.agent !== 'judge');
  const lastStart = Math.max(...specialists.map((r) => r.startedAt));
  const firstFinish = Math.min(...specialists.map((r) => r.finishedAt ?? Infinity));
  console.log(
    lastStart < firstFinish
      ? c.green('  ✓ all four specialists started before any of them finished (concurrent, not a pipeline)')
      : c.yellow('  ! specialists did not overlap'),
  );

  console.log(c.bold('\nEvent timeline (domain events)'));
  const base = new Date(k.state.timeline[0]?.at ?? Date.now()).getTime();
  for (const e of k.state.timeline.filter((x) => !/^(inference|function_call|model\.answer|participant)/.test(x.event))) {
    console.log(`  +${String(new Date(e.at).getTime() - base).padStart(5)} ms  ${e.agent.padEnd(13)} ${e.event}${e.detail ? c.dim(`  ${e.detail}`) : ''}`);
  }
  console.log(c.dim(`  (${k.state.timeline.length} timeline entries incl. ${k.state.timeline.filter((x) => x.event === 'function_call.started').length} tool calls; full log in ${k.logFile})`));

  if (report.rejections.length) {
    console.log(c.bold('\nCross-checks applied by agent 5'));
    for (const r of report.rejections) console.log(`  ✗ ${r.symbol} rejected by ${r.by}: ${r.reason}`);
  }
  console.log(c.bold('\nSource check'));
  console.log(report.removedUnsourced.length ? report.removedUnsourced.map((x) => `  - ${x}`).join('\n') : '  nothing removed — every number shown has a source');

  // Chat: one default question, or any number of --ask="…" questions (asked in order, so follow-ups work).
  const asked = process.argv.filter((a) => a.startsWith('--ask=')).map((a) => a.slice('--ask='.length));
  const questions = asked.length ? asked : [lang === 'sr' ? 'Koliko mogu da uštedim do kraja meseca?' : 'How much can I save by the end of the month?'];
  for (const question of questions) {
    console.log(c.bold(`\nChat › ${question}`));
    const { answer, turn } = await k.askDetailed(question);
    console.log(`  Kasica › ${answer.replace(/\n+/g, '\n           ')}`);
    console.log(c.dim(`  (answered by: ${turn.claims.join(', ') || 'Kasica'} → Kasica${turn.removed.length ? `; source check removed ${turn.removed.length}` : ''})`));
  }

  if (mode === 'live') {
    const u = k.state.llm;
    let cost = 0;
    for (const [model, m] of Object.entries(u.byModel)) {
      const p = PRICE_PER_M[model] ?? { in: 0, out: 0 };
      cost += (m.inputTokens * p.in + m.outputTokens * p.out) / 1e6;
    }
    console.log(c.bold('\nLLM usage'));
    console.log(`  calls ${u.calls}, input ${u.inputTokens} tokens, output ${u.outputTokens} tokens, ≈ $${cost.toFixed(4)} (rough list-price estimate)`);
    for (const [model, m] of Object.entries(u.byModel)) console.log(c.dim(`  ${model}: ${m.calls} calls, ${m.inputTokens} in / ${m.outputTokens} out`));
  }
  if (record) {
    const u = k.state.llm;
    const recording: Recording = {
      kind: 'kasica-live-recording',
      recordedAt: new Date().toISOString(),
      models: Object.keys(u.byModel),
      llm: { calls: u.calls, inputTokens: u.inputTokens, outputTokens: u.outputTokens },
      settings: { ...k.state.settings },
      events: recorder.events,
      report,
      runs: k.state.agentRuns.filter((r) => r.reportId === report.id),
      chat: k.state.chat.map((t) => ({ questionId: t.questionId, question: t.question, answer: t.answer ?? '', claims: [...t.claims] })),
    };
    const json = `${JSON.stringify(recording, null, 1)}\n`;
    assertNoSecrets(json);
    mkdirSync('data/replay', { recursive: true });
    const file = `data/replay/live-${recording.recordedAt.slice(0, 16).replace(/:/g, '-')}.json`;
    writeFileSync(file, json);
    console.log(c.bold(`\nRecorded ${recording.events.length} events → ${file}`));
  }
  console.log(`\n${c.dim(`${DISCLAIMER.sr}\n${DISCLAIMER.en}`)}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
