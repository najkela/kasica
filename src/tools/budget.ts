import type { Avatar } from '../data/load.js';
import { VARIABLE_CATEGORIES, type Statement, type Transaction } from '../data/statement.js';
import { type BudgetResult, type CategoryStatus, type Sourced } from '../types.js';
import { derived, round, rule } from './sourcing.js';

export type BudgetInput = { avatar: Avatar; statement: Statement; today?: string };

export const BUFFER_RULE = rule(1, 'keep one month of fixed + planned variable costs as a safety buffer');

/** Source of anything summed from the statement; carries the placeholder marker of the unit prices behind it. */
export function statementSource(st: Statement): Sourced<number> {
  const synthetic = st.transactions.some((t) => t.priceSource.includes('Synthetic demo price'));
  return { value: 0, source: `statement.json (${st.source})${synthetic ? '; unit prices: Synthetic demo price (fictional client)' : ''}`, asOf: st.asOf };
}
const STATEMENT_SRC = statementSource;

function parts(today: string) {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { month: today.slice(0, 7), day: d, daysInMonth };
}

function prevMonth(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

const isVariable = (t: Transaction) => (VARIABLE_CATEGORIES as readonly string[]).includes(t.category);
const sum = (txs: Transaction[]) => txs.reduce((a, t) => a + t.amount.value, 0);

export function todayOf(input: BudgetInput): string {
  return input.today ?? input.statement.asOf;
}

/** Tool: account balance today = opening balance + income − spending up to today. */
export function accountBalance(input: BudgetInput): Sourced<number> {
  const today = todayOf(input);
  const txs = input.statement.transactions.filter((t) => t.date <= today);
  const value = input.statement.openingBalance.value + sum(txs.filter((t) => t.direction === 'in')) - sum(txs.filter((t) => t.direction === 'out'));
  return derived(round(value), 'opening balance + income − spending (statement)', [input.statement.openingBalance, STATEMENT_SRC(input.statement)]);
}

/** Tool: fixed costs paid this month (yes/no per item). */
export function fixedCostsStatus(input: BudgetInput): BudgetResult['fixedCosts'] {
  const today = todayOf(input);
  const { month } = parts(today);
  return input.avatar.fixedCosts.map((f) => {
    const tx = input.statement.transactions.find((t) => t.fixedId === f.id && t.date.startsWith(month) && t.date <= today);
    return {
      id: f.id,
      name: f.name,
      amount: f.amount,
      paid: derived(Boolean(tx), tx ? `paid on ${tx.date} (statement)` : `not in statement by ${today} (due day ${f.dueDay.value})`, [STATEMENT_SRC(input.statement)]),
    };
  });
}

/** Tool: spend per category vs plan this month, deviation % vs the full-month plan. */
export function spendVsPlan(input: BudgetInput): CategoryStatus[] {
  const today = todayOf(input);
  const { month, day, daysInMonth } = parts(today);
  const txs = input.statement.transactions.filter((t) => t.date.startsWith(month) && t.date <= today);
  return input.avatar.variablePlan.map((p) => {
    const spentV = sum(txs.filter((t) => t.category === p.category));
    const spent = derived(round(spentV), `sum of ${p.category} transactions ${month}-01…${today}`, [STATEMENT_SRC(input.statement)]);
    const deviationPct = derived(round(((spentV - p.plan.value) / p.plan.value) * 100, 1), '(spent − plan) ÷ plan × 100', [spent, p.plan]);
    const proRataPlan = derived(round((p.plan.value * day) / daysInMonth), `plan × ${day}/${daysInMonth} days`, [p.plan]);
    return { category: p.category, plan: p.plan, spent, deviationPct, proRataPlan };
  });
}

/** Tool: days left in the month (after today). */
export function daysLeft(input: BudgetInput): Sourced<number> {
  const today = todayOf(input);
  const { day, daysInMonth } = parts(today);
  return { value: daysInMonth - day, source: `calendar: ${daysInMonth} days in ${today.slice(0, 7)}, today ${today}`, asOf: today };
}

/**
 * Tool: projected free capital at month end =
 * balance − unpaid fixed costs − projected remaining variable spend (current run-rate × days left) − safety buffer.
 */
export function projectedFreeCapital(input: BudgetInput) {
  const today = todayOf(input);
  const { day } = parts(today);
  const balance = accountBalance(input);
  const fixed = fixedCostsStatus(input);
  const unpaidV = fixed.filter((f) => !f.paid.value).reduce((a, f) => a + f.amount.value, 0);
  const unpaidFixed = derived(round(unpaidV), 'sum of fixed costs not yet paid this month', [...fixed.map((f) => f.amount), ...fixed.map((f) => f.paid)]);
  const cats = spendVsPlan(input);
  const spentV = cats.reduce((a, c) => a + c.spent.value, 0);
  const left = daysLeft(input);
  const remainingVariable = derived(round((spentV / day) * left.value), `variable spent ÷ ${day} days × ${left.value} days left`, [...cats.map((c) => c.spent), left]);
  const bufferV = input.avatar.fixedCosts.reduce((a, f) => a + f.amount.value, 0) + input.avatar.variablePlan.reduce((a, p) => a + p.plan.value, 0);
  const buffer = derived(round(bufferV * BUFFER_RULE.value), 'one month of fixed costs + variable plan', [
    BUFFER_RULE,
    ...input.avatar.fixedCosts.map((f) => f.amount),
    ...input.avatar.variablePlan.map((p) => p.plan),
  ]);
  const projectedBalance = derived(round(balance.value - unpaidFixed.value - remainingVariable.value), 'balance − unpaid fixed − projected variable', [balance, unpaidFixed, remainingVariable]);
  const freeCapital = derived(round(Math.max(0, projectedBalance.value - buffer.value)), 'projected month-end balance − safety buffer (min 0)', [projectedBalance, buffer]);
  return { balance, unpaidFixed, remainingVariable, projectedBalance, buffer, freeCapital };
}

/** Tool: variable spending vs the same days of the previous month. */
export function compareWithPreviousMonth(input: BudgetInput): BudgetResult['previousMonth'] {
  const today = todayOf(input);
  const { month, day } = parts(today);
  const prev = prevMonth(month);
  const pick = (m: string) => input.statement.transactions.filter((t) => isVariable(t) && t.date.startsWith(m) && Number(t.date.slice(8, 10)) <= day);
  const cur = derived(round(sum(pick(month))), `variable spend ${month} days 1–${day}`, [STATEMENT_SRC(input.statement)]);
  const prv = derived(round(sum(pick(prev))), `variable spend ${prev} days 1–${day}`, [STATEMENT_SRC(input.statement)]);
  const changePct = derived(prv.value ? round(((cur.value - prv.value) / prv.value) * 100, 1) : 0, '(current − previous) ÷ previous × 100', [cur, prv]);
  return { month: prev, variableSpent: prv, currentVariableSpent: cur, changePct };
}

/** Tool: how much cutting a category by `cutPct`% for the rest of the month would save (at its current run-rate). */
export function estimateCutSavings(input: BudgetInput, category: string, cutPct: number) {
  const cat = spendVsPlan(input).find((c) => c.category === category);
  if (!cat) return { error: `unknown category ${category}`, categories: input.avatar.variablePlan.map((p) => p.category) };
  const today = todayOf(input);
  const { day } = parts(today);
  const left = daysLeft(input);
  const pct = Math.min(100, Math.max(0, cutPct));
  const runRate = derived(round(cat.spent.value / day), `${category} spent ÷ ${day} days`, [cat.spent]);
  const savings = derived(round(runRate.value * left.value * (pct / 100)), `daily run-rate × ${left.value} days left × ${pct}%`, [runRate, left]);
  return { category, cutPct: pct, dailyRunRate: runRate, daysLeft: left, savings };
}

/**
 * Tool: can the client afford a purchase (a thing, not a stock)? Compares the price with the projected free capital
 * at month end (which already keeps a one-month reserve). Reports numbers only; the decision is the client's.
 */
export function checkPurchase(input: BudgetInput, price: Sourced<number>) {
  const free = projectedFreeCapital(input);
  const remaining = derived(round(free.freeCapital.value - price.value), 'projected free capital − purchase price', [free.freeCapital, price]);
  const pctOfFree = derived(free.freeCapital.value > 0 ? round((price.value / free.freeCapital.value) * 100, 1) : 0, 'price ÷ free capital × 100', [price, free.freeCapital]);
  return {
    price,
    freeCapital: free.freeCapital,
    balance: free.balance,
    buffer: free.buffer,
    fits: remaining.value >= 0,
    remainingAfter: remaining.value >= 0 ? remaining : undefined,
    shortfall: remaining.value < 0 ? derived(-remaining.value, 'purchase price − projected free capital', [remaining]) : undefined,
    pctOfFree,
  };
}

/**
 * Tool: where the money went this month (up to today): fixed costs already paid and variable spending per category,
 * largest first, each with its share of the total outflow so far. Unpaid fixed costs are listed separately.
 */
export function topSpending(input: BudgetInput) {
  const today = todayOf(input);
  const { month } = parts(today);
  const fixed = fixedCostsStatus(input);
  const items = [
    ...fixed.filter((f) => f.paid.value).map((f) => ({ kind: 'fixed' as const, id: f.id, name: f.name, amount: f.amount })),
    ...spendVsPlan(input).map((c) => ({ kind: 'variable' as const, id: c.category, name: c.category, amount: c.spent, plan: c.plan, deviationPct: c.deviationPct })),
  ];
  const totalV = items.reduce((a, i) => a + i.amount.value, 0);
  const total = derived(round(totalV), `paid fixed costs + variable spending ${month}-01…${today}`, items.map((i) => i.amount));
  const ranked = items
    .sort((a, b) => b.amount.value - a.amount.value)
    .map((i) => ({ ...i, sharePct: derived(totalV ? round((i.amount.value / totalV) * 100, 1) : 0, 'amount ÷ total outflow this month × 100', [i.amount, total]) }));
  const unpaidFixed = fixed.filter((f) => !f.paid.value).map((f) => ({ id: f.id, name: f.name, amount: f.amount }));
  return { month, asOf: today, total, items: ranked, unpaidFixed };
}

/** Everything the submit tool stores (numbers by code; advice text by the model). */
export function computeBudget(input: BudgetInput, advice: string[]): BudgetResult {
  const today = todayOf(input);
  const free = projectedFreeCapital(input);
  const income = input.statement.transactions
    .filter((t) => t.direction === 'in' && t.date.startsWith(today.slice(0, 7)) && t.date <= today)
    .reduce((a, t) => a + t.amount.value, 0);
  return {
    month: today.slice(0, 7),
    balance: free.balance,
    income: derived(round(income), 'income received this month (statement)', [STATEMENT_SRC(input.statement)]),
    fixedCosts: fixedCostsStatus(input),
    categories: spendVsPlan(input),
    daysLeft: daysLeft(input),
    projectedFreeCapital: free.freeCapital,
    previousMonth: compareWithPreviousMonth(input),
    advice,
  };
}
