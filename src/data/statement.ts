import { mulberry32 } from '../runtime/rng.js';
import type { Sourced } from '../types.js';

export type Category = 'income' | 'fixed' | 'food' | 'gym' | 'comfort' | 'entertainment' | 'transport';
export const VARIABLE_CATEGORIES = ['food', 'gym', 'comfort', 'entertainment', 'transport'] as const;
export type VariableCategory = (typeof VARIABLE_CATEGORIES)[number];

export type Transaction = {
  id: string;
  date: string;
  description: string;
  category: Category;
  direction: 'in' | 'out';
  /** Always positive, RSD. */
  amount: Sourced<number>;
  /** Where the unit price came from. */
  priceSource: string;
  fixedId?: string;
};

export type Statement = {
  source: string;
  asOf: string;
  seed: number;
  currency: 'RSD';
  period: { from: string; to: string };
  months: { month: string; profile: 'expensive' | 'cheap' | 'normal'; note: string }[];
  openingBalance: Sourced<number>;
  transactions: Transaction[];
};

type SourcedLike = { value: number; source: string; asOf: string };
export type AvatarData = {
  monthlyNetSalary: SourcedLike;
  salaryDay: SourcedLike;
  openingBalance: SourcedLike & { asOf: string };
  fixedCosts: { id: string; name: string; amount: SourcedLike; dueDay: SourcedLike }[];
  variablePlan: { category: string; name: string; plan: SourcedLike }[];
  dietShoppingList: { product: string; monthlyQuantity: SourcedLike; unit: string }[];
};
export type PriceItem = { name: string; unit: string; price: SourcedLike & { asOf: string } };
export type PricesData = { products: Record<string, PriceItem>; services: Record<string, PriceItem> };

const pad = (n: number) => String(n).padStart(2, '0');
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

const PROFILES = [
  { month: '2026-09', profile: 'expensive', note: 'car repair + weekend trip + more dining out' },
  { month: '2026-10', profile: 'cheap', note: 'quiet month, fewer outings' },
  { month: '2026-11', profile: 'normal', note: 'current month, concert ticket pushes entertainment over plan' },
] as const;

/**
 * Deterministic synthetic statement: 3 months of daily transactions (Sep, Oct full; Nov up to `today`).
 * Every amount = quantity × unit price from prices.json, so its source is traceable.
 */
export function generateStatement(avatar: AvatarData, prices: PricesData, opts: { seed?: number; today?: string } = {}): Statement {
  const seed = opts.seed ?? 42;
  const today = opts.today ?? '2026-11-20';
  const rand = mulberry32(seed);
  const genSource = `Synthetic statement (seed ${seed})`;
  const txs: Transaction[] = [];
  let n = 0;

  const add = (date: string, category: Category, description: string, amount: number, priceSource: string, extra: Partial<Transaction> = {}) => {
    if (date > today) return;
    txs.push({
      id: `t${++n}`,
      date,
      description,
      category,
      direction: category === 'income' ? 'in' : 'out',
      amount: { value: Math.round(amount), source: `${genSource}; unit price: ${priceSource}`, asOf: date },
      priceSource,
      ...extra,
    });
  };
  const svc = (key: string) => {
    const p = prices.services[key];
    if (!p) throw new Error(`missing service price ${key}`);
    return p;
  };
  const buy = (date: string, category: Category, key: string, qty = 1, label?: string) => {
    const p = svc(key);
    add(date, category, label ?? (qty === 1 ? p.name : `${p.name} × ${qty}`), qty * p.price.value, `prices.json services.${key} (${p.price.source})`);
  };
  const jitter = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

  for (const { month, profile } of PROFILES) {
    const [y, m] = month.split('-').map(Number) as [number, number];
    const last = daysIn(y, m);
    const d = (day: number) => `${month}-${pad(Math.min(Math.max(day, 1), last))}`;

    // Income and fixed costs
    add(d(avatar.salaryDay.value), 'income', 'Zarada (neto)', avatar.monthlyNetSalary.value, `avatar.json monthlyNetSalary (${avatar.monthlyNetSalary.source})`);
    for (const f of avatar.fixedCosts) {
      add(d(f.dueDay.value), 'fixed', f.name, f.amount.value, `avatar.json fixedCosts.${f.id} (${f.amount.source})`, { fixedId: f.id });
    }

    // Food: groceries every ~3 days; quantities split from the monthly diet list
    const foodFactor = profile === 'cheap' ? 0.9 : profile === 'expensive' ? 1.05 : 1;
    const groceries = avatar.dietShoppingList.filter((i) => !['whey_protein', 'creatine'].includes(i.product));
    const tripDays: number[] = [];
    for (let day = 2; day <= last; day += jitter(3, 4)) tripDays.push(day);
    for (const day of tripDays) {
      let total = 0;
      const names: string[] = [];
      for (const item of groceries) {
        const p = prices.products[item.product];
        if (!p) throw new Error(`missing product price ${item.product}`);
        const qty = Math.round(((item.monthlyQuantity.value * foodFactor) / tripDays.length) * (0.8 + rand() * 0.4) * 100) / 100;
        total += qty * p.price.value;
        if (names.length < 3 && qty > 0) names.push(p.name);
      }
      add(d(day), 'food', `Maxi/Idea — ${names.join(', ')}…`, total, `prices.json products (diet list) (${prices.products.chicken_breast!.price.source})`);
    }
    for (const key of ['whey_protein', 'creatine']) {
      const item = avatar.dietShoppingList.find((i) => i.product === key)!;
      const p = prices.products[key]!;
      add(d(jitter(3, 6)), 'food', `Suplementi — ${p.name}`, item.monthlyQuantity.value * p.price.value, `prices.json products.${key} (${p.price.source})`);
    }

    // Gym
    buy(d(2), 'gym', 'gym_membership');
    const shakes = profile === 'cheap' ? 2 : 3;
    for (let i = 0; i < shakes; i++) buy(d(jitter(4, last)), 'gym', 'gym_shake');

    // Comfort
    buy(d(jitter(8, 18)), 'comfort', 'massage');
    if (profile === 'expensive') buy(d(jitter(3, 25)), 'comfort', 'cosmetics');

    // Entertainment
    if (profile === 'expensive') {
      buy(d(13), 'entertainment', 'weekend_trip');
      buy(d(jitter(3, 9)), 'entertainment', 'restaurant');
      buy(d(jitter(18, 27)), 'entertainment', 'restaurant');
      buy(d(jitter(10, 20)), 'entertainment', 'bar');
      buy(d(jitter(20, 28)), 'entertainment', 'cinema');
    } else if (profile === 'cheap') {
      buy(d(jitter(5, 12)), 'entertainment', 'cinema');
      buy(d(jitter(14, 24)), 'entertainment', 'bar');
      buy(d(jitter(24, 30)), 'entertainment', 'cinema');
    } else {
      buy(d(7), 'entertainment', 'concert');
      buy(d(jitter(9, 14)), 'entertainment', 'restaurant');
      buy(d(jitter(15, 19)), 'entertainment', 'cinema');
      buy(d(jitter(23, 28)), 'entertainment', 'bar');
    }

    // Transport
    buy(d(jitter(1, 6)), 'transport', 'fuel');
    if (profile === 'expensive') buy(d(jitter(16, 24)), 'transport', 'fuel', 1);
    const rides = profile === 'cheap' ? 3 : 5;
    for (let i = 0; i < rides; i++) buy(d(jitter(1, last)), 'transport', 'bus_ticket');
    if (profile === 'expensive') buy(d(jitter(10, 26)), 'transport', 'taxi');
    if (profile === 'expensive') buy(d(21), 'transport', 'car_repair');
  }

  txs.sort((a, b) => (a.date === b.date ? Number(a.id.slice(1)) - Number(b.id.slice(1)) : a.date < b.date ? -1 : 1));
  return {
    source: genSource,
    asOf: today,
    seed,
    currency: 'RSD',
    period: { from: '2026-09-01', to: today },
    months: PROFILES.map((p) => ({ ...p })),
    openingBalance: { value: avatar.openingBalance.value, source: `avatar.json openingBalance (${avatar.openingBalance.source})`, asOf: avatar.openingBalance.asOf },
    transactions: txs,
  };
}

/** Variable spend per month (RSD), optionally only up to a given day of month. */
export function variableSpendByMonth(statement: Pick<Statement, 'transactions'>, uptoDay?: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of statement.transactions) {
    if (!(VARIABLE_CATEGORIES as readonly string[]).includes(t.category)) continue;
    if (uptoDay !== undefined && Number(t.date.slice(8, 10)) > uptoDay) continue;
    const m = t.date.slice(0, 7);
    out[m] = (out[m] ?? 0) + t.amount.value;
  }
  return out;
}
