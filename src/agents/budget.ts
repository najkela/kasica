import type { Agent } from '@mozaik-ai/core';
import { CATEGORY_LABEL, fmt, langOf } from '../format.js';
import { markFinish, publish, type KasicaContext } from '../runtime/context.js';
import { EV, type ReadyPayload } from '../runtime/events.js';
import { sequence, type MockView } from '../runtime/mock-runner.js';
import { handler, OnEvent } from '../runtime/specs.js';
import { allocation, convert } from '../tools/allocation.js';
import {
  accountBalance, checkPurchase, compareWithPreviousMonth, computeBudget, daysLeft, estimateCutSavings, fixedCostsStatus,
  projectedFreeCapital, spendVsPlan, todayOf, topSpending, type BudgetInput,
} from '../tools/budget.js';
import type { CategoryStatus } from '../types.js';
import { collectNumbers } from './numbers.js';
import { createSpecialist, reportMarker } from './specialist.js';
import { codeTool } from './tools.js';

export const BUDGET_INSTRUCTION = `You are agent 1 of Kasica: Budget & savings.
The client is an IT employee in Belgrade (salary and costs in RSD) on a strict diet who trains in the gym.
Use your tools to check: account balance, which fixed costs are paid, spending per category vs plan, days left,
projected free capital until month end, and the comparison with the previous month.
Then give 2–4 concrete, kind pieces of advice, e.g. "Entertainment is 30% over plan with 10 days left; cutting it by half saves X RSD"
(use estimate_cut_savings for X). Write the advice in the client's language.`;

export function budgetInput(ctx: KasicaContext): BudgetInput {
  return { avatar: ctx.data.avatar, statement: ctx.data.statement };
}

export function createBudgetAgent(ctx: KasicaContext): Agent {
  return createSpecialist(ctx, {
    key: 'budget',
    name: 'Budget',
    instruction: BUDGET_INSTRUCTION,
    submitToolName: 'submit_budget',
    prompt: (ctx, reportId) =>
      `${reportMarker(reportId)} Language: ${ctx.state.settings.lang}. Analyse this month's budget and submit it with submit_budget.`,
    makeTools: (ctx, reportId, selfId) => {
      const input = budgetInput(ctx);
      return [
        codeTool('get_account_balance', 'Account balance today (RSD).', {}, [], () => ({ balance: accountBalance(input) })),
        codeTool('get_fixed_costs_status', 'Fixed costs this month and whether each is paid.', {}, [], () => ({ fixedCosts: fixedCostsStatus(input) })),
        codeTool('get_spend_vs_plan', 'Spending per variable category this month vs plan, with deviation % from the full-month plan.', {}, [], () => ({ categories: spendVsPlan(input) })),
        codeTool('get_days_left', 'Days left in the current month.', {}, [], () => ({ daysLeft: daysLeft(input) })),
        codeTool('get_projected_free_capital', 'Projected free capital at month end (after unpaid fixed costs, projected variable spend and a one-month safety buffer).', {}, [], () =>
          projectedFreeCapital(input),
        ),
        codeTool('compare_with_previous_month', 'Variable spending this month vs the same days of the previous month.', {}, [], () => ({
          comparison: compareWithPreviousMonth(input),
        })),
        codeTool(
          'get_top_spending',
          'Where the money went this month so far: paid fixed costs and variable categories, largest first, with % of the total.',
          {},
          [],
          () => topSpending(input),
        ),
        codeTool(
          'check_purchase',
          'Can the client afford a purchase of a thing (not a stock)? Compares the price with projected free capital at month end.',
          { price: { type: 'number', exclusiveMinimum: 0 }, currency: { type: 'string', enum: ['RSD', 'EUR', 'USD'] } },
          ['price'],
          ({ price, currency }) => {
            const cur = (currency ?? 'RSD') as 'RSD' | 'EUR' | 'USD';
            const p = { value: Number(price), source: 'client question', asOf: todayOf(input) };
            const asked = { amount: p, currency: cur, ...(cur === 'RSD' ? {} : { rate: ctx.state.fx[cur] }) };
            return { asked, ...checkPurchase(input, convert(p, cur, 'RSD', ctx.state.fx)) };
          },
        ),
        codeTool(
          'estimate_cut_savings',
          'How much RSD cutting one category by cutPct % for the rest of the month would save.',
          { category: { type: 'string', enum: input.avatar.variablePlan.map((p) => p.category) }, cutPct: { type: 'number', minimum: 0, maximum: 100 } },
          ['category', 'cutPct'],
          ({ category, cutPct }) => estimateCutSavings(input, String(category), Number(cutPct)),
        ),
        codeTool(
          'submit_budget',
          'Submit the budget analysis. All numbers are attached by code; you provide the advice sentences.',
          { advice: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5 } },
          ['advice'],
          ({ advice }) => {
            if (reportId === 'manifest' || reportId !== ctx.state.currentReportId) return { ok: false, reason: 'stale report' };
            if (ctx.state.budget) return { ok: false, reason: 'already submitted for this report' };
            ctx.state.budget = computeBudget(input, Array.isArray(advice) ? advice.map(String) : [String(advice)]);
            markFinish(ctx, 'budget', reportId);
            publish(ctx, selfId, EV.budgetReady, { reportId, agent: 'budget' } satisfies ReadyPayload);
            return { ok: true };
          },
        ),
      ];
    },
    mockPolicy: budgetMockPolicy,
    extraHandlers: (ctx, selfId) => [
      // Cross-check: reject candidates whose position is larger than the free capital allotted to it.
      handler(new OnEvent(EV.candidatesReady), ({ event }) => {
        const p = event.payload as ReadyPayload & { version?: number };
        const budget = ctx.state.budget;
        if (!budget || p.reportId !== ctx.state.currentReportId) return;
        for (const r of budgetRejections(ctx)) {
          publish(ctx, selfId(), EV.candidateRejected, { ...r, version: p.version });
        }
      }),
    ],
  });
}

/** Pure check used by the handler (and tests). */
export function budgetRejections(ctx: KasicaContext) {
  const budget = ctx.state.budget;
  const reportId = ctx.state.currentReportId!;
  if (!budget) return [];
  const sized = ctx.state.candidates.filter((c) => c.position);
  const alloc = allocation(budget.projectedFreeCapital, ctx.state.fx, sized.length);
  const { perPosition } = alloc;
  collectNumbers(alloc, ctx.state.reportFacts);
  const sr = ctx.state.settings.lang === 'sr';
  const f = (x: number) => fmt(x, sr ? 'sr' : 'en');
  return sized
    .filter((c) => c.position!.amount.value > perPosition.value)
    .map((c) => ({
      reportId,
      symbol: c.symbol,
      by: 'budget' as const,
      reason: sr
        ? `Pozicija od ${f(c.position!.amount.value)} USD (${f(c.position!.qty.value)} × ${f(c.lastClose.value)}) je veća od ${f(perPosition.value)} USD slobodnog kapitala po poziciji.`
        : `Position ${f(c.position!.amount.value)} USD (${f(c.position!.qty.value)} × ${f(c.lastClose.value)}) exceeds the ${f(perPosition.value)} USD of free capital available per position.`,
    }));
}

function mostOver(cats: CategoryStatus[]): CategoryStatus | undefined {
  return [...cats].sort((a, b) => b.deviationPct.value - a.deviationPct.value)[0];
}

/** Scripted "model" for mock mode: calls every tool, then writes advice using only tool numbers. */
export const budgetMockPolicy = sequence(
  [
    { call: 'get_account_balance' },
    { call: 'get_fixed_costs_status' },
    { call: 'get_spend_vs_plan' },
    { call: 'get_days_left' },
    { call: 'get_projected_free_capital' },
    { call: 'compare_with_previous_month' },
    (v: MockView) => ({ call: 'estimate_cut_savings', args: { category: mostOver(v.results.get_spend_vs_plan.categories)?.category ?? 'entertainment', cutPct: 50 } }),
    (v: MockView) => ({ call: 'submit_budget', args: { advice: mockAdvice(v) } }),
  ],
  () => 'Budget submitted.',
);

function mockAdvice(v: MockView): string[] {
  const lang = langOf(v.userMessage);
  const cats = v.results.get_spend_vs_plan.categories as CategoryStatus[];
  const over = mostOver(cats)!;
  const cut = v.results.estimate_cut_savings;
  const free = v.results.get_projected_free_capital;
  const cmp = v.results.compare_with_previous_month.comparison;
  const label = CATEGORY_LABEL[over.category]?.[lang] ?? over.category;
  const days = v.results.get_days_left.daysLeft.value;
  const ch = cmp.changePct.value as number;
  if (lang === 'en') {
    return [
      over.deviationPct.value > 0
        ? `${label} is ${fmt(over.deviationPct.value, 'en')}% over the monthly plan with ${days} days left; cutting it by ${cut.cutPct}% saves about ${fmt(cut.savings.value, 'en')} RSD.`
        : `All categories are within plan with ${days} days left.`,
      `Projected free capital at month end: ${fmt(free.freeCapital.value, 'en')} RSD, after keeping a ${fmt(free.buffer.value, 'en')} RSD safety buffer.`,
      `Variable spending is ${fmt(Math.abs(ch), 'en')}% ${ch >= 0 ? 'higher' : 'lower'} than in the same days of last month.`,
    ];
  }
  return [
    over.deviationPct.value > 0
      ? `${label} je ${fmt(over.deviationPct.value, 'sr')}% iznad mesečnog plana, a ostalo je još ${days} dana; ako smanjite za ${cut.cutPct}%, uštedećete oko ${fmt(cut.savings.value, 'sr')} RSD.`
      : `Sve kategorije su u okviru plana, a ostalo je još ${days} dana.`,
    `Projektovani slobodan kapital do kraja meseca: ${fmt(free.freeCapital.value, 'sr')} RSD, uz rezervu od ${fmt(free.buffer.value, 'sr')} RSD.`,
    `Varijabilna potrošnja je ${fmt(Math.abs(ch), 'sr')}% ${ch >= 0 ? 'veća' : 'manja'} nego u istim danima prošlog meseca.`,
  ];
}
