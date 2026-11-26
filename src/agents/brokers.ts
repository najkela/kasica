import type { Agent } from '@mozaik-ai/core';
import { fmt, langOf } from '../format.js';
import { markFinish, publish, type KasicaContext } from '../runtime/context.js';
import { EV, type ReadyPayload } from '../runtime/events.js';
import { sequence, type MockView } from '../runtime/mock-runner.js';
import { handler, OnEvent } from '../runtime/specs.js';
import { MAX_COST_PCT } from '../tools/allocation.js';
import { brokerFacts, cheapestBroker, costsAtAllBrokers, exceedsCostLimit, SAMPLE_TRADES_USD } from '../tools/brokers.js';
import type { BrokerResult, CandidateCost, Rejection } from '../types.js';
import { collectNumbers } from './numbers.js';
import { createSpecialist, reportMarker } from './specialist.js';
import { codeTool } from './tools.js';

export const BROKERS_INSTRUCTION = `You are agent 3 of Kasica: Brokers & risk.
You compare four brokers available to a client in Serbia using public information only (no legal or tax interpretation):
regulator, investor-protection-fund membership, commission rule, custody and FX conversion fees, useful tools
(stop-loss, education) and risky tools (high leverage, frequent-trading incentives).
Use list_brokers and trade_cost, then call submit_brokers with one short, neutral comment per broker that
mentions protection and risks. Fees may be placeholders — say so when they are.`;

const usd = (value: number) => ({ value, source: 'Kasica sample trade size (USD)', asOf: '2026-11-20' });

export function brokerResults(ctx: KasicaContext, comments: Map<string, string>): BrokerResult[] {
  const { brokers } = ctx.data;
  const fx = ctx.state.fx;
  return brokers.map((b) => {
    const facts = brokerFacts(b, fx);
    return {
      id: b.id,
      name: b.name,
      type: b.type,
      regulator: b.regulator,
      investorProtectionFund: { ...facts.investorProtectionFund, value: facts.investorProtectionFund.value === true },
      sampleCosts: SAMPLE_TRADES_USD.map((a) => costsAtAllBrokers([b], usd(a), 'USD', fx)[0]!.cost),
      usefulTools: b.usefulTools,
      riskyTools: b.riskyTools,
      comment: comments.get(b.id) ?? '',
    };
  });
}

/** Pure cross-check: cheapest broker per sized candidate; reject if even that costs > 3%. */
export function brokerChecks(ctx: KasicaContext): { costs: CandidateCost[]; rejections: Rejection[] } {
  const reportId = ctx.state.currentReportId!;
  const costs: CandidateCost[] = [];
  const rejections: Rejection[] = [];
  for (const c of ctx.state.candidates.filter((x) => x.position)) {
    const best = cheapestBroker(ctx.data.brokers, c.position!.amount, 'USD', ctx.state.fx);
    collectNumbers(best, ctx.state.reportFacts);
    costs.push({ symbol: c.symbol, brokerId: best.brokerId, brokerName: best.brokerName, cost: best.cost });
    if (exceedsCostLimit(best.cost.costPct.value)) {
      rejections.push({
        reportId,
        symbol: c.symbol,
        by: 'brokers',
        reason: `Cheapest broker (${best.brokerName}) costs ${best.cost.cost.value} USD = ${best.cost.costPct.value}% of the ${c.position!.amount.value} USD position, above the ${MAX_COST_PCT.value}% limit.`,
      });
    }
  }
  return { costs, rejections };
}

export function createBrokersAgent(ctx: KasicaContext): Agent {
  return createSpecialist(ctx, {
    key: 'brokers',
    name: 'Brokers',
    instruction: BROKERS_INSTRUCTION,
    submitToolName: 'submit_brokers',
    prompt: (ctx, reportId) =>
      `${reportMarker(reportId)} Language: ${ctx.state.settings.lang}. Compare the four brokers and submit with submit_brokers.`,
    makeTools: (ctx, reportId, selfId) => [
      codeTool('list_brokers', 'Public facts and fee rules for the four brokers.', {}, [], () => ({
        brokers: ctx.data.brokers.map((b) => brokerFacts(b, ctx.state.fx)),
      })),
      codeTool(
        'trade_cost',
        'Total cost of one trade of the given amount at each broker, and the cost as % of the trade.',
        { amount: { type: 'number', exclusiveMinimum: 0 }, currency: { type: 'string', enum: ['USD', 'EUR', 'RSD'] } },
        ['amount'],
        ({ amount, currency }) => {
          const cur = (currency ?? 'USD') as 'USD' | 'EUR' | 'RSD';
          const a = { value: Number(amount), source: 'requested trade amount', asOf: '2026-11-20' };
          return { costs: costsAtAllBrokers(ctx.data.brokers, a, cur, ctx.state.fx) };
        },
      ),
      codeTool(
        'submit_brokers',
        'Submit one short comment per broker. Code attaches the facts and sample costs (100/500/1000 USD).',
        { comments: { type: 'array', items: { type: 'object', properties: { brokerId: { type: 'string' }, text: { type: 'string' } }, required: ['brokerId', 'text'] } } },
        ['comments'],
        ({ comments }) => {
          if (reportId === 'manifest' || reportId !== ctx.state.currentReportId) return { ok: false, reason: 'stale report' };
          if (ctx.state.brokerAnalysis) return { ok: false, reason: 'already submitted for this report' };
          const m = new Map<string, string>((Array.isArray(comments) ? comments : []).map((c: { brokerId?: string; text?: string }) => [String(c.brokerId), String(c.text ?? '')]));
          ctx.state.brokerAnalysis = brokerResults(ctx, m);
          markFinish(ctx, 'brokers', reportId);
          publish(ctx, selfId, EV.brokersReady, { reportId, agent: 'brokers' } satisfies ReadyPayload);
          return { ok: true };
        },
      ),
    ],
    mockPolicy: brokersMockPolicy,
    extraHandlers: (ctx, selfId) => [
      handler(new OnEvent(EV.candidatesReady), ({ event }) => {
        const p = event.payload as ReadyPayload & { version?: number };
        if (p.reportId !== ctx.state.currentReportId) return;
        const { costs, rejections } = brokerChecks(ctx);
        ctx.state.candidateCosts = costs;
        for (const r of rejections) publish(ctx, selfId(), EV.candidateRejected, { ...r, version: p.version });
      }),
    ],
  });
}

export const brokersMockPolicy = sequence(
  [{ call: 'list_brokers' }, { call: 'trade_cost', args: { amount: 500, currency: 'USD' } }, (v: MockView) => ({ call: 'submit_brokers', args: { comments: mockComments(v) } })],
  () => 'Brokers submitted.',
);

function mockComments(v: MockView) {
  const lang = langOf(v.userMessage);
  const costs = new Map<string, any>(v.results.trade_cost.costs.map((c: any) => [c.brokerId, c.cost]));
  return v.results.list_brokers.brokers.map((b: any) => {
    const c = costs.get(b.id);
    const pct = fmt(c.costPct.value, lang);
    const protectedTxt =
      b.investorProtectionFund.value === true
        ? lang === 'en' ? 'member of the investor protection fund' : 'član Fonda za zaštitu investitora'
        : b.investorProtectionFund.value === false
          ? lang === 'en' ? 'not in the Serbian investor protection fund' : 'nije u srpskom Fondu za zaštitu investitora'
          : lang === 'en' ? 'fund membership not confirmed yet' : 'članstvo u fondu još nije potvrđeno';
    const risky = b.riskyTools.length ? (lang === 'en' ? ` Risky tools: ${b.riskyTools.join(', ')}.` : ` Rizični alati: ${b.riskyTools.join(', ')}.`) : '';
    const text =
      lang === 'en'
        ? `${b.regulator}; ${protectedTxt}. A 500 USD trade costs ${pct}% (placeholder fees).${risky}`
        : `${b.regulator}; ${protectedTxt}. Kupovina od 500 USD košta ${pct}% (privremene naknade).${risky}`;
    return { brokerId: b.id, text };
  });
}
