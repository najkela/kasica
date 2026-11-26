import type { Agent } from '@mozaik-ai/core';
import { DATA_NOT_ADVICE } from '../disclaimer.js';
import { fmt, langOf } from '../format.js';
import { markFinish, publish, type KasicaContext } from '../runtime/context.js';
import { EV, type ReadyPayload } from '../runtime/events.js';
import { sequence, type MockView } from '../runtime/mock-runner.js';
import { handler, OnEvent } from '../runtime/specs.js';
import { analyseAll, analyseSymbol, change30dPct, indicator, lastClose, sizeCandidates, volatility20dPct } from '../tools/market.js';
import type { Candidate } from '../types.js';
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

/** Store candidates (sized against the budget if it is known), bump the version and publish `candidates.ready`. */
export function publishCandidates(ctx: KasicaContext, selfId: string, reportId: string, cands: Candidate[]): void {
  const budget = ctx.state.budget;
  ctx.state.candidates = sizeCandidates(cands, budget?.projectedFreeCapital, ctx.state.fx);
  ctx.state.candidatesSizedForBudget = Boolean(budget);
  ctx.state.candidatesVersion += 1;
  publish(ctx, selfId, EV.candidatesReady, {
    reportId,
    agent: 'opportunities',
    sizedForBudget: Boolean(budget),
    version: ctx.state.candidatesVersion,
  } satisfies ReadyPayload & { version: number });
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
