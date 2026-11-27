import type { Agent } from '@mozaik-ai/core';
import { fmt, langOf } from '../format.js';
import { markFinish, publish, type KasicaContext } from '../runtime/context.js';
import { EV, type ReadyPayload } from '../runtime/events.js';
import { sequence, type MockView } from '../runtime/mock-runner.js';
import { handler, OnEvent } from '../runtime/specs.js';
import { MAX_COST_PCT } from '../tools/allocation.js';
import { brokerFacts, cheapestBroker, cheapestLicensed, costsAtAllBrokers, exceedsCostLimit, SAMPLE_TRADES_USD, tradeCost } from '../tools/brokers.js';
import type { BrokerResult, CandidateCost, Rejection, Sourced } from '../types.js';
import { lastClose as lastCloseOf } from '../tools/market.js';
import { collectNumbers } from './numbers.js';
import { createSpecialist, reportMarker } from './specialist.js';
import { codeTool } from './tools.js';

export const BROKERS_INSTRUCTION = `You are agent 3 of Kasica: Brokers & risk.
You compare four firms a client in Serbia might use, from public information only (no legal or tax interpretation):
licence in Serbia, regulator, investor-protection-fund membership, published commission, annual custody fee and FX
conversion fee, useful tools (stop-loss, education) and risky tools (high leverage, frequent-trading incentives).
A fee that is null was not published by the firm: say "not published", never guess it. Only firms with published fees
get a computed cost; say why the others do not (feeNote). Annual fees are % per year, not a monthly amount.
Use list_brokers and trade_cost, then call submit_brokers with one short, neutral comment per broker that
mentions licence, protection and risks.`;

const usd = (value: number) => ({ value, source: 'Kasica sample trade size (USD)', asOf: '2026-11-20' });

export function brokerResults(ctx: KasicaContext, comments: Map<string, string>): BrokerResult[] {
  const { brokers } = ctx.data;
  const fx = ctx.state.fx;
  return brokers.map((b) => {
    const facts = brokerFacts(b);
    return {
      id: b.id,
      name: b.name,
      type: b.type,
      regulator: b.regulator,
      feeStatus: b.feeStatus,
      feeNote: b.feeNote,
      tariff: b.tariff,
      licensedInSerbia: facts.licensedInSerbia,
      investorProtectionFund: facts.investorProtectionFund,
      offersShareTrading: facts.offersShareTrading,
      commissionPercent: facts.commissionPercent,
      commissionMinimum: facts.commissionMinimum,
      custodyAnnualPct: facts.custodyAnnualPct,
      fxConversionPct: facts.fxConversionPct,
      sampleCosts: SAMPLE_TRADES_USD.flatMap((a) => {
        const c = tradeCost(b, usd(a), 'USD', fx);
        return c ? [c.cost] : [];
      }),
      usefulTools: b.usefulTools,
      riskyTools: b.riskyTools,
      comment: comments.get(b.id) ?? '',
    };
  });
}

/**
 * Pure cross-check. The decision uses only brokers that may be offered (licensed in Serbia, share buying, published
 * fees); a candidate is rejected when even the cheapest of them costs more than 3%. The cheapest unlicensed broker
 * (XTB) is recorded for reference only and never decides.
 */
export function brokerChecks(ctx: KasicaContext): { costs: CandidateCost[]; rejections: Rejection[] } {
  const reportId = ctx.state.currentReportId!;
  const sr = ctx.state.settings.lang === 'sr';
  const costs: CandidateCost[] = [];
  const rejections: Rejection[] = [];
  const unlicensed = ctx.data.brokers.filter((b) => !b.licensedInSerbia.value);
  for (const c of ctx.state.candidates.filter((x) => x.status === 'proposed' && x.position)) {
    const amount = c.position!.amount;
    const best = cheapestLicensed(ctx.data.brokers, amount, 'USD', ctx.state.fx);
    const ref = cheapestBroker(unlicensed, amount, 'USD', ctx.state.fx);
    if (ref) collectNumbers(ref, ctx.state.reportFacts);
    if (!best) {
      rejections.push({
        reportId,
        symbol: c.symbol,
        by: 'brokers',
        reason: sr
          ? 'Nijedan broker sa dozvolom u Srbiji ne objavljuje tarifu za kupovinu akcija.'
          : 'No broker licensed in Serbia publishes a tariff for buying shares.',
      });
      continue;
    }
    collectNumbers(best, ctx.state.reportFacts);
    costs.push({
      symbol: c.symbol,
      brokerId: best.brokerId,
      brokerName: best.brokerName,
      licensedInSerbia: true,
      cost: best.cost,
      ...(ref ? { unlicensedReference: { brokerId: ref.brokerId, brokerName: ref.brokerName, cost: ref.cost } } : {}),
    });
    if (exceedsCostLimit(best.cost.costPct.value)) {
      const f = (x: number) => fmt(x, sr ? 'sr' : 'en');
      rejections.push({
        reportId,
        symbol: c.symbol,
        by: 'brokers',
        reason: sr
          ? `Kod brokera ${best.brokerName} trošak je ${f(best.cost.cost.value)} USD = ${f(best.cost.costPct.value)}% pozicije od ${f(amount.value)} USD, iznad granice od ${MAX_COST_PCT.value}%.`
          : `At ${best.brokerName} the cost is ${f(best.cost.cost.value)} USD = ${f(best.cost.costPct.value)}% of the ${f(amount.value)} USD position, above the ${MAX_COST_PCT.value}% limit.`,
      });
    }
  }
  return { costs, rejections };
}

/** "Koliko košta kupovina KO?" — the amount's basis is stated, never assumed silently. */
export function stockPurchaseCost(ctx: KasicaContext, symbol: string, clientAmountUsd?: number) {
  const series = ctx.data.market[symbol];
  if (!series) return { error: `${symbol} is not in Kasica data` };
  const lastClose = lastCloseOf(series);
  const s = ctx.state;
  const step = [...s.negotiation.steps].reverse().find((st) => st.proposals.some((p) => p.symbol === symbol));
  const proposal = step?.proposals.find((p) => p.symbol === symbol);
  let basis: { kind: 'client_amount' } | { kind: 'proposal'; round: number; qty: Sourced<number> } | { kind: 'one_share' };
  let amount: Sourced<number>;
  if (clientAmountUsd) {
    basis = { kind: 'client_amount' };
    amount = { value: clientAmountUsd, source: 'client question', asOf: lastClose.asOf };
  } else if (step && proposal) {
    basis = { kind: 'proposal', round: step.round, qty: proposal.qty };
    amount = proposal.amount;
  } else {
    basis = { kind: 'one_share' };
    amount = lastClose;
  }
  const licensed = cheapestLicensed(ctx.data.brokers, amount, 'USD', s.fx);
  const unlicensed = cheapestBroker(ctx.data.brokers.filter((b) => !b.licensedInSerbia.value), amount, 'USD', s.fx);
  return {
    symbol,
    lastClose,
    basis,
    amount,
    currency: 'USD',
    licensed: licensed && { brokerName: licensed.brokerName, cost: licensed.cost },
    withinLimit: licensed ? licensed.cost.costPct.value <= MAX_COST_PCT.value : undefined,
    limitPct: MAX_COST_PCT,
    unlicensedReference: unlicensed && { brokerName: unlicensed.brokerName, cost: unlicensed.cost },
    finalStatus: s.candidates.find((c) => c.symbol === symbol)?.status,
  };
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
        brokers: ctx.data.brokers.map((b) => brokerFacts(b)),
      })),
      codeTool(
        'trade_cost',
        'Total cost of one trade of the given amount at each broker that publishes its fees, and the cost as % of the trade.',
        { amount: { type: 'number', exclusiveMinimum: 0 }, currency: { type: 'string', enum: ['USD', 'EUR', 'RSD'] } },
        ['amount'],
        ({ amount, currency }) => {
          const cur = (currency ?? 'USD') as 'USD' | 'EUR' | 'RSD';
          const a = { value: Number(amount), source: 'requested trade amount', asOf: '2026-11-20' };
          return {
            costs: costsAtAllBrokers(ctx.data.brokers, a, cur, ctx.state.fx),
            notComputed: ctx.data.brokers.filter((x) => !tradeCost(x, a, cur, ctx.state.fx)).map((x) => ({ brokerId: x.id, name: x.name, reason: x.feeNote })),
          };
        },
      ),
      codeTool(
        'stock_purchase_cost',
        'Cost of buying one stock: at the amount the client gives, else at the amount proposed for it in the latest negotiation round, else for one share at the last close. Licensed brokers decide; the unlicensed one is a reference only.',
        { symbol: { type: 'string', enum: Object.keys(ctx.data.market) }, amount: { type: 'number', exclusiveMinimum: 0 } },
        ['symbol'],
        ({ symbol, amount }) => stockPurchaseCost(ctx, String(symbol).toUpperCase(), amount === undefined ? undefined : Number(amount)),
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
  const en = lang === 'en';
  const costs = new Map<string, any>(v.results.trade_cost.costs.map((c: any) => [c.brokerId, c.cost]));
  return v.results.list_brokers.brokers.map((b: any) => {
    const c = costs.get(b.id);
    const licence = b.licensedInSerbia.value
      ? en ? 'licensed in Serbia' : 'ima dozvolu u Srbiji'
      : en ? 'not licensed by the Serbian Securities Commission' : 'nema dozvolu Komisije za HoV u Srbiji';
    const fund =
      b.investorProtectionFund.value === true
        ? en ? 'member of the investor protection fund' : 'član Fonda za zaštitu investitora'
        : b.investorProtectionFund.value === false
          ? en ? 'not in the Serbian investor protection fund' : 'nije u srpskom Fondu za zaštitu investitora'
          : en ? 'fund membership not published' : 'članstvo u Fondu nije objavljeno';
    const cost = c
      ? en
        ? `A 500 USD buy costs ${fmt(c.costPct.value, lang)}%${c.fxFeeNotPublished ? ' (commission only; the FX conversion fee is not published)' : ''}.`
        : `Kupovina od 500 USD košta ${fmt(c.costPct.value, lang)}%${c.fxFeeNotPublished ? ' (samo provizija; naknada za konverziju nije objavljena)' : ''}.`
      : b.feeStatus === 'max_only'
        ? en ? 'Only maximum fees are published, so no cost is computed.' : 'Objavljene su samo maksimalne naknade, pa trošak ne računamo.'
        : en ? 'It does not offer share buying, so no cost is computed.' : 'Ne nudi kupovinu akcija, pa trošak ne računamo.';
    const risky = b.riskyTools.length ? (en ? ` Risky tools: ${b.riskyTools.join(', ')}.` : ` Rizični alati: ${b.riskyTools.join(', ')}.`) : '';
    return { brokerId: b.id, text: `${b.regulator}; ${licence}; ${fund}. ${cost}${risky}` };
  });
}
