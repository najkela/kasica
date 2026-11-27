import { describe, expect, it } from 'vitest';
import { budgetMockPolicy } from '../src/agents/budget.js';
import { loadData } from '../src/data/load.js';
import {
  accountBalance, compareWithPreviousMonth, computeBudget, daysLeft, estimateCutSavings, fixedCostsStatus,
  projectedFreeCapital, spendVsPlan,
} from '../src/tools/budget.js';
import { createKasica } from '../src/runtime/kasica.js';
import { isFixtureSource } from '../src/types.js';

const data = loadData({ market: 'fixture' });
const input = { avatar: data.avatar, statement: data.statement };
const novVar = (cat: string) =>
  data.statement.transactions.filter((t) => t.category === cat && t.date >= '2026-11-01' && t.date <= '2026-11-20').reduce((a, t) => a + t.amount.value, 0);

describe('agent 1 tools (statement seed 42, today 2026-11-20)', () => {
  it('account balance = opening + 3 salaries − fixed − variable', () => {
    // 120,000 + 3×215,000 − (2×108,300 + 90,300 paid in Nov) − (85,805 + 36,758 + 35,658)
    expect(accountBalance(input).value).toBe(299_879);
    expect(accountBalance(input).source).toMatch(/^Kasica calc: .*Synthetic demo price/);
  });

  it('fixed costs paid this month: all but the loan (due on the 25th)', () => {
    const f = fixedCostsStatus(input);
    expect(f.map((x) => [x.name, x.paid.value])).toEqual([
      ['Kirija (stan, Vračar)', true],
      ['Komunalije i struja', true],
      ['Telefon i internet', true],
      ['Rata keš kredita', false],
      ['Pretplate (striming, cloud)', true],
    ]);
  });

  it('spend vs plan with deviation %', () => {
    const c = Object.fromEntries(spendVsPlan(input).map((x) => [x.category, x]));
    expect(c.entertainment!.spent.value).toBe(7250); // concert 4200 + restaurant 2400 + cinema 650
    expect(c.entertainment!.plan.value).toBe(5500);
    expect(c.entertainment!.deviationPct.value).toBe(31.8);
    expect(c.entertainment!.proRataPlan.value).toBe(3667);
    for (const k of ['food', 'gym', 'comfort', 'transport']) expect(c[k]!.spent.value).toBe(novVar(k));
    const total = Object.values(c).reduce((a, x) => a + x.spent.value, 0);
    expect(total).toBe(35_658);
  });

  it('days left in month', () => {
    expect(daysLeft(input).value).toBe(10);
  });

  it('projected free capital until month end', () => {
    const p = projectedFreeCapital(input);
    expect(p.unpaidFixed.value).toBe(18_000);
    expect(p.remainingVariable.value).toBe(17_829); // 35,658 ÷ 20 × 10
    expect(p.projectedBalance.value).toBe(264_050);
    expect(p.buffer.value).toBe(150_300);
    expect(p.freeCapital.value).toBe(113_750);
  });

  it('comparison with previous month (same days)', () => {
    const oct = data.statement.transactions
      .filter((t) => ['food', 'gym', 'comfort', 'entertainment', 'transport'].includes(t.category) && t.date >= '2026-10-01' && t.date <= '2026-10-20')
      .reduce((a, t) => a + t.amount.value, 0);
    const c = compareWithPreviousMonth(input);
    expect(c.month).toBe('2026-10');
    expect(c.variableSpent.value).toBe(oct);
    expect(c.currentVariableSpent.value).toBe(35_658);
    expect(c.changePct.value).toBe(Math.round(((35_658 - oct) / oct) * 1000) / 10);
  });

  it('estimate cut savings at the current run-rate', () => {
    const s = estimateCutSavings(input, 'entertainment', 50) as any;
    expect(s.dailyRunRate.value).toBe(363); // 7250 / 20 = 362.5 → 363
    expect(s.savings.value).toBe(1815); // 363 × 10 × 50%
    expect((estimateCutSavings(input, 'nope', 10) as any).error).toBeDefined();
  });

  it('every number in the budget result is sourced; placeholder origin propagates', () => {
    const b = computeBudget(input, ['x']);
    const walk = (n: any): void => {
      if (n && typeof n === 'object') {
        if ('value' in n && typeof n.value !== 'object') {
          expect(typeof n.source).toBe('string');
          expect(typeof n.asOf).toBe('string');
        } else Object.values(n).forEach(walk);
      }
    };
    walk(b);
    expect(isFixtureSource(b.projectedFreeCapital.source)).toBe(false);
    expect(b.projectedFreeCapital.source).toMatch(/Synthetic/);
  });
});

describe('agent 1 in the runtime', () => {
  it('submits state.budget with advice built only from tool numbers', async () => {
    const k = createKasica({ logDir: null, data });
    await k.requestReport();
    const b = k.state.budget!;
    expect(b.projectedFreeCapital.value).toBe(113_750);
    expect(b.advice[0]).toContain('Zabava je 31,8% iznad mesečnog plana');
    expect(b.advice[0]).toContain('1.815 RSD');
    expect(typeof budgetMockPolicy).toBe('function');
  });
});
