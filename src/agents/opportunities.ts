import type { Agent } from '@mozaik-ai/core';
import { DATA_NOT_ADVICE } from '../disclaimer.js';
import { fmt, langOf } from '../format.js';
import { markFinish, publish, type KasicaContext } from '../runtime/context.js';
import { EV, type ReadyPayload } from '../runtime/events.js';
import { sequence, type MockView } from '../runtime/mock-runner.js';
import { handler, OnEvent } from '../runtime/specs.js';
import { analyseAll, analyseSymbol, change30dPct, indicator, lastClose, sizeCandidates, volatility20dPct } from '../tools/market.js';
import { allocation, MAX_COST_PCT } from '../tools/allocation.js';
import { cheapestLicensed } from '../tools/brokers.js';
import { counterProposal, MAX_ROUNDS, minimumViableAmount, noneExplanation, type CounterProposal } from '../tools/negotiation.js';
import type { Candidate, NegotiationStep, Rejection } from '../types.js';
import { collectNumbers } from './numbers.js';
import { createSpecialist, reportMarker } from './specialist.js';
import { codeTool } from './tools.js';

export const OPPORTUNITIES_INSTRUCTION = `You are agent 2 of Kasica: Investment opportunities.
You analyse 12 US stocks with the team's Kasica indicator (EMA55/EMA76 trend line; green = rising, red = falling),
the last close, the 30-day change and the 20-day volatility. Start with scan_market (it covers all symbols);
look deeper at a symbol only if needed. Then call submit_candidates with one short reasoning sentence per symbol you
want to comment on (at least every green one). Code picks and sizes the positions; you only explain.
Every output is "${DATA_NOT_ADVICE.en}" / "${DATA_NOT_ADVICE.sr}"`;

export type ScanRow = {
  symbol: string;
  signal: 'green' | 'red';
  validBars: number;
  lastClose: Candidate['lastClose'];
  change30dPct: Candidate['change30dPct'];
  volatility20dPct: Candidate['volatility20dPct'];
};

export function scanMarket(ctx: KasicaContext): ScanRow[] {
  return analyseAll(ctx.data.market).map((c) => ({
    symbol: c.symbol,
    signal: c.indicator.signal,
    validBars: c.indicator.validBars,
    lastClose: c.lastClose,
    change30dPct: c.change30dPct,
    volatility20dPct: c.volatility20dPct,
  }));
}

const proposalsOf = (cands: Candidate[]) =>
  cands.filter((c) => c.status === 'proposed' && c.position).map((c) => ({ symbol: c.symbol, qty: c.position!.qty, amount: c.position!.amount }));

/** Bump the version, record the negotiation step (once sized for the budget) and publish `candidates.ready`. */
function announce(ctx: KasicaContext, selfId: string, reportId: string, kind: NegotiationStep['kind'], round: number): void {
  const sized = ctx.state.candidatesSizedForBudget;
  ctx.state.candidatesVersion += 1;
  const version = ctx.state.candidatesVersion;
  const proposals = proposalsOf(ctx.state.candidates);
  const budget = ctx.state.budget;
  // Round 0 splits the investable amount between the proposed positions; a counter-proposal gives it all to one.
  const split = sized && budget && proposals.length ? allocation(budget.projectedFreeCapital, ctx.state.fx, kind === 'initial' ? proposals.length : 1) : undefined;
  const splitInfo = split && { investable: split.investable, positions: kind === 'initial' ? Math.min(proposals.length, 3) : 1, perPosition: split.perPosition };
  if (splitInfo) collectNumbers(splitInfo, ctx.state.reportFacts);
  if (sized) ctx.state.negotiation.steps.push({ round, version, kind, proposals, rejections: [], ...(splitInfo ? { split: splitInfo } : {}) });
  publish(ctx, selfId, EV.candidatesReady, {
    reportId,
    agent: 'opportunities',
    sizedForBudget: sized,
    version,
    round,
    kind,
    proposals: proposals.map((p) => ({ symbol: p.symbol, qty: p.qty.value, amount: p.amount.value })),
    ...(splitInfo ? { split: { investable: splitInfo.investable.value, positions: splitInfo.positions, perPosition: splitInfo.perPosition.value } } : {}),
  } satisfies ReadyPayload & { version: number; round: number; kind: string; proposals: unknown[]; split?: unknown });
}

/** Store candidates (sized against the budget if it is known), bump the version and publish `candidates.ready`. */
export function publishCandidates(ctx: KasicaContext, selfId: string, reportId: string, cands: Candidate[]): void {
  const budget = ctx.state.budget;
  ctx.state.candidates = sizeCandidates(cands, budget?.projectedFreeCapital, ctx.state.fx);
  ctx.state.candidatesSizedForBudget = Boolean(budget);
  announce(ctx, selfId, reportId, 'initial', 0);
}

/** Agent 2's new proposal: one candidate at the counter-proposed size; every other candidate goes back to "watch". */
function publishCounter(ctx: KasicaContext, selfId: string, reportId: string, cp: CounterProposal, round: number): void {
  ctx.state.candidates = ctx.state.candidates.map((c) =>
    c.symbol === cp.symbol
      ? { ...c, status: 'proposed', rejections: [], position: { qty: cp.qty, amount: cp.amount, currency: 'USD', sizedFor: 'budget' } }
      : { ...c, status: 'watch', rejections: [], position: undefined },
  );
  announce(ctx, selfId, reportId, cp.kind, round);
}

/**
 * After agents 1 and 3 have checked a sized proposal (same fan-out, so run one tick later): settle if something
 * passed, otherwise answer with a counter-proposal (at most MAX_ROUNDS), otherwise settle with "nothing passes".
 */
export function negotiate(ctx: KasicaContext, selfId: string, reportId: string, version: number): void {
  const s = ctx.state;
  if (reportId !== s.currentReportId || version !== s.candidatesVersion || s.negotiation.outcome || !s.budget) return;
  const step = s.negotiation.steps.at(-1);
  if (!step || step.version !== version) return;
  const lang = s.settings.lang;
  const rejected = new Set(step.rejections.map((r) => r.symbol));
  const passed = step.proposals.filter((p) => !rejected.has(p.symbol)).map((p) => p.symbol);
  const settle = (result: 'passed' | 'none', symbols: string[], explanation: string) => {
    s.negotiation.outcome = { result, symbols, explanation };
    publish(ctx, selfId, EV.candidatesSettled, { reportId, agent: 'opportunities', version, result, symbols, explanation, rounds: step.round });
  };
  if (passed.length) {
    const list = passed.join(', ');
    return settle('passed', passed, lang === 'sr' ? `${list} prolazi proveru budžeta i troškova brokera.` : `${list} passes the budget and broker-cost checks.`);
  }
  const free = s.budget.projectedFreeCapital;
  const { investable } = allocation(free, s.fx, 1);
  const minViable = minimumViableAmount(ctx.data.brokers, s.fx);
  collectNumbers({ investable, minViable }, s.reportFacts);
  const none = () =>
    settle('none', [], noneExplanation(lang, investable, minViable, minViable ? cheapestLicensed(ctx.data.brokers, minViable, 'USD', s.fx)?.brokerName : undefined));
  if (step.round >= MAX_ROUNDS) return none();
  const everProposed = new Set(s.negotiation.steps.flatMap((x) => x.proposals.map((p) => p.symbol)));
  const tried = new Set(s.negotiation.steps.filter((x) => x.kind !== 'initial').flatMap((x) => x.proposals.map((p) => p.symbol)));
  const cp = counterProposal(s.candidates, everProposed, tried, free, s.fx, ctx.data.brokers);
  if (!cp) return none();
  collectNumbers(cp, s.reportFacts);
  const round = step.round + 1;
  const f = (x: number) => fmt(x, lang);
  const prevN = step.split?.positions ?? step.proposals.length;
  // The 50% and 3% limits stay; what changes is the split: the whole investable amount goes to one position.
  const whole =
    lang === 'sr'
      ? prevN > 1
        ? `krug ${step.round} je delio 50% slobodnog kapitala (${f(investable.value)} USD) na ${prevN} pozicije, a sada ceo taj iznos ide jednoj`
        : `ceo iznos od 50% slobodnog kapitala (${f(investable.value)} USD) ide jednoj poziciji`
      : prevN > 1
        ? `round ${step.round} split 50% of free capital (${f(investable.value)} USD) between ${prevN} positions; now the whole amount goes to one`
        : `the whole 50% of free capital (${f(investable.value)} USD) goes to one position`;
  const why =
    cp.kind === 'larger_amount'
      ? lang === 'sr'
        ? `Veći iznos: ${cp.symbol} ${f(cp.qty.value)} kom. = ${f(cp.amount.value)} USD (${whole}); kod brokera ${cp.broker.brokerName} trošak ${f(cp.broker.cost.costPct.value)}% (granica ${MAX_COST_PCT.value}%).`
        : `Larger amount: ${cp.symbol} ${f(cp.qty.value)} shares = ${f(cp.amount.value)} USD (${whole}); cost at ${cp.broker.brokerName} ${f(cp.broker.cost.costPct.value)}% (limit ${MAX_COST_PCT.value}%).`
      : lang === 'sr'
        ? `Drugi kandidat: ${cp.symbol} ${f(cp.qty.value)} kom. = ${f(cp.amount.value)} USD (${whole}); kod brokera ${cp.broker.brokerName} trošak ${f(cp.broker.cost.costPct.value)}% (granica ${MAX_COST_PCT.value}%).`
        : `Another candidate: ${cp.symbol} ${f(cp.qty.value)} shares = ${f(cp.amount.value)} USD (${whole}); cost at ${cp.broker.brokerName} ${f(cp.broker.cost.costPct.value)}% (limit ${MAX_COST_PCT.value}%).`;
  publish(ctx, selfId, EV.candidatesRevised, { reportId, agent: 'opportunities', round, kind: cp.kind, symbol: cp.symbol, amount: cp.amount.value, reason: why });
  publishCounter(ctx, selfId, reportId, cp, round);
}

/**
 * The numbers inside a rejection reason. Reasons are written by code (the check handlers of agents 1 and 3, from
 * sourced amounts and tariffs), never by a model, so a chat answer may quote them. Read in the reason's language.
 */
export function reasonNumbers(reason: string, lang: 'sr' | 'en'): number[] {
  return [...reason.matchAll(/\d+(?:[.,]\d+)*/g)]
    .map((m) => Number(lang === 'sr' ? m[0].replace(/\./g, '').replace(',', '.') : m[0].replace(/,/g, '')))
    .filter(Number.isFinite);
}

/** Read-only view of the negotiation for chat answers ("Zašto je KO odbijena?"). Reasons are the agents' own texts. */
export function negotiationView(ctx: KasicaContext) {
  const s = ctx.state;
  return {
    hasReport: Boolean(s.report),
    selectionRule:
      'round 0 proposes up to 3 green stocks with the highest 30-day change and splits 50% of free capital between them; a counter-proposal gives that whole amount to one position. The 50% and 3% limits never change.',
    steps: s.negotiation.steps.map((st) => ({
      round: st.round,
      kind: st.kind,
      proposals: st.proposals.map((p) => ({ symbol: p.symbol, qty: p.qty, amount: p.amount })),
      split: st.split,
      rejections: st.rejections.map((r) => ({ symbol: r.symbol, by: r.by, reason: r.reason, numbers: reasonNumbers(r.reason, s.settings.lang) })),
    })),
    outcome: s.negotiation.outcome,
    symbols: s.candidates.map((c) => ({ symbol: c.symbol, signal: c.indicator.signal, status: c.status })),
  };
}

export function createOpportunitiesAgent(ctx: KasicaContext): Agent {
  return createSpecialist(ctx, {
    key: 'opportunities',
    name: 'Opportunities',
    instruction: OPPORTUNITIES_INSTRUCTION,
    submitToolName: 'submit_candidates',
    prompt: (ctx, reportId) =>
      `${reportMarker(reportId)} Language: ${ctx.state.settings.lang}. Scan the 12 symbols with the Kasica indicator and submit your candidates.`,
    makeTools: (ctx, reportId, selfId) => {
      const series = (symbol: unknown) => ctx.data.market[String(symbol).toUpperCase()];
      const symbolArg = { symbol: { type: 'string', enum: Object.keys(ctx.data.market) } };
      return [
        codeTool('scan_market', 'Kasica indicator signal, last close, 30-day change % and 20-day volatility % for all 12 symbols.', {}, [], () => ({
          rows: scanMarket(ctx),
          dataKind: ctx.data.marketKind,
        })),
        codeTool(
          'get_negotiation',
          'The negotiation of the latest report between agents 2, 1 and 3: each round with its proposals, every rejection with its reason, and the outcome; plus each symbol\'s signal and final status.',
          {},
          [],
          () => negotiationView(ctx),
        ),
        codeTool('get_kasica_indicator', 'Kasica indicator values (fast, slow, macd, sig1, previous sig1, signal, validBars) for one symbol.', symbolArg, ['symbol'], ({ symbol }) => {
          const s = series(symbol);
          return s ? indicator(s) : { error: `unknown symbol ${symbol}` };
        }),
        codeTool('get_market_stats', 'Last close, 30-day change % and 20-day volatility % for one symbol.', symbolArg, ['symbol'], ({ symbol }) => {
          const s = series(symbol);
          return s ? { lastClose: lastClose(s), change30dPct: change30dPct(s), volatility20dPct: volatility20dPct(s) } : { error: `unknown symbol ${symbol}` };
        }),
        codeTool(
          'submit_candidates',
          'Submit your reasoning per symbol. Code attaches the indicator values and sizes up to 3 green candidates.',
          {
            reasoning: {
              type: 'array',
              items: { type: 'object', properties: { symbol: { type: 'string' }, text: { type: 'string' } }, required: ['symbol', 'text'] },
            },
          },
          ['reasoning'],
          ({ reasoning }) => {
            if (reportId === 'manifest' || reportId !== ctx.state.currentReportId) return { ok: false, reason: 'stale report' };
            if (ctx.state.candidatesVersion > 0) return { ok: false, reason: 'already submitted for this report' };
            const notes = new Map<string, string>(
              (Array.isArray(reasoning) ? reasoning : []).map((r: { symbol?: string; text?: string }) => [String(r.symbol).toUpperCase(), String(r.text ?? '')]),
            );
            const cands = Object.values(ctx.data.market)
              .map(analyseSymbol)
              .filter((c): c is Candidate => c !== null)
              .map((c) => ({ ...c, reasoning: notes.get(c.symbol) ?? '' }));
            publishCandidates(ctx, selfId, reportId, cands);
            markFinish(ctx, 'opportunities', reportId);
            return { ok: true, proposed: ctx.state.candidates.filter((c) => c.status === 'proposed').map((c) => c.symbol) };
          },
        ),
      ];
    },
    mockPolicy: opportunitiesMockPolicy,
    extraHandlers: (ctx, selfId) => [
      // Independent of the budget at start; when the budget arrives, resize to the free capital and re-publish.
      handler(new OnEvent(EV.budgetReady), ({ event }) => {
        const { reportId } = event.payload as ReadyPayload;
        if (reportId !== ctx.state.currentReportId || ctx.state.candidates.length === 0 || ctx.state.candidatesSizedForBudget) return;
        publishCandidates(ctx, selfId(), reportId, ctx.state.candidates);
      }),
      // Negotiation: collect the verdicts of agents 1 and 3 on the current proposal…
      handler(new OnEvent(EV.candidateRejected), ({ event }) => {
        const r = event.payload as Rejection;
        const step = ctx.state.negotiation.steps.at(-1);
        if (r.reportId !== ctx.state.currentReportId || !step || r.version !== step.version) return;
        if (!step.rejections.some((x) => x.symbol === r.symbol && x.by === r.by)) step.rejections.push(r);
      }),
      // …and answer once both have checked it (they react to the same candidates.ready, synchronously).
      handler(new OnEvent(EV.candidatesReady), ({ event }) => {
        const p = event.payload as ReadyPayload & { version: number };
        if (!p.sizedForBudget || p.reportId !== ctx.state.currentReportId) return;
        setTimeout(() => negotiate(ctx, selfId(), p.reportId, p.version), 0);
      }),
    ],
  });
}

export const opportunitiesMockPolicy = sequence(
  [{ call: 'scan_market' }, (v: MockView) => ({ call: 'submit_candidates', args: { reasoning: mockReasoning(v) } })],
  () => 'Candidates submitted.',
);

function mockReasoning(v: MockView): { symbol: string; text: string }[] {
  const lang = langOf(v.userMessage);
  return (v.results.scan_market.rows as ScanRow[]).map((r) => {
    const ch = fmt(r.change30dPct.value, lang);
    const vol = fmt(r.volatility20dPct.value, lang);
    const text =
      lang === 'en'
        ? `Kasica indicator is ${r.signal} (${r.signal === 'green' ? 'rising' : 'falling'}); 30-day change ${ch}%, 20-day volatility ${vol}%. ${DATA_NOT_ADVICE.en}`
        : `Kasica indikator je ${r.signal === 'green' ? 'zelen (raste)' : 'crven (opada)'}; promena za 30 dana ${ch}%, volatilnost (20 dana) ${vol}%. ${DATA_NOT_ADVICE.sr}`;
    return { symbol: r.symbol, text };
  });
}
