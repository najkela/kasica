import { describe, expect, it } from 'vitest';
import { budgetTopic, purchaseOfThing, stockMentions, wantsStockPick } from '../src/agents/intent.js';
import { splitSentences } from '../src/agents/numbers.js';
import { createKasica } from '../src/runtime/kasica.js';
import { fixtureData } from './fixture-data.js';

const first = (answer: string) => splitSentences(answer.split('\n\n')[0]!)[0]!;

async function ask(...questions: string[]) {
  const k = createKasica({ logDir: null, data: fixtureData() });
  await k.requestReport();
  const out: { answer: string; claims: string[]; removed: string[] }[] = [];
  for (const q of questions) {
    const { answer, turn } = await k.askDetailed(q);
    out.push({ answer, claims: [...turn.claims].sort(), removed: turn.removed });
  }
  return out;
}

describe('question understanding (Latin, Cyrillic, case forms)', () => {
  it('stocks by name in any case, and stocks that are not in the data', () => {
    expect(stockMentions('Da li da kupim Teslu?').known).toEqual(['TSLA']);
    expect(stockMentions('Да ли да купим Теслу?').known).toEqual(['TSLA']);
    expect(stockMentions('Šta misliš o akcijama Epla i Koka-Kole?').known.sort()).toEqual(['AAPL', 'KO']);
    expect(stockMentions('Da li da kupim Netflix?')).toEqual({ known: [], unknown: ['Netflix'] });
    expect(stockMentions('Kupiti akcije NFLX?').unknown).toEqual(['NFLX']);
  });

  it('a stock pick, a thing to buy with its price, budget topics', () => {
    expect(wantsStockPick('Šta da kupim?')).toBe(true);
    expect(wantsStockPick('Шта да купим?')).toBe(true);
    expect(wantsStockPick('What should I buy?')).toBe(true);
    expect(purchaseOfThing('Mogu li da kupim telefon od 80000 dinara?')).toEqual({ amount: 80000, currency: 'RSD' });
    expect(purchaseOfThing('Могу ли да купим телефон од 80.000 динара?')).toEqual({ amount: 80000, currency: 'RSD' });
    expect(purchaseOfThing('Da li da kupim Teslu?')).toBeUndefined();
    expect(budgetTopic('Koliko plaćam kiriju?')).toEqual({ kind: 'fixed', id: 'rent' });
    expect(budgetTopic('Колико плаћам кирију?')).toEqual({ kind: 'fixed', id: 'rent' });
    expect(budgetTopic('Koliko sam potrošio na zabavu?')).toEqual({ kind: 'category', category: 'entertainment' });
  });
});

describe('chat: the first sentence answers the question', () => {
  it('"Koliko plaćam kiriju?" and "Koliko sam potrošio na zabavu?" give different answers about those categories', async () => {
    const [rent, fun] = await ask('Koliko plaćam kiriju?', 'Koliko sam potrošio na zabavu?');
    expect(rent!.claims).toEqual(['budget']);
    expect(first(rent!.answer)).toBe('Kirija (stan, Vračar): 70.000 RSD mesečno, a ovog meseca je već plaćeno.');
    expect(first(fun!.answer)).toBe('Na zabavu ste ovog meseca potrošili 7.250 RSD, a plan je 5.500 RSD (+31,8%).');
    expect(rent!.removed).toEqual([]);
    expect(fun!.removed).toEqual([]);
  });

  it('"Da li da kupim Teslu?" (Latin and Cyrillic): no recommendation, the data Kasica checks', async () => {
    const [lat, cyr] = await ask('Da li da kupim Teslu?', 'Да ли да купим Теслу?');
    expect(lat!.claims).toEqual(['opportunities']);
    expect(first(lat!.answer)).toBe('Kasica vam ne kaže da li da kupite TSLA — to bi bio investicioni savet; evo šta pokazuju podaci.');
    expect(lat!.answer).toMatch(/TSLA je (zelena \(raste\)|crvena \(opada\)) na Kasica indikatoru; poslednja cena .* USD/);
    expect(cyr!.claims).toEqual(['opportunities']);
    expect(first(cyr!.answer)).toMatch(/^Касица вам не каже да ли да купите TSLA/);
    expect(lat!.removed).toEqual([]);
  });

  it('"Šta da kupim?": no pick, what the system can check', async () => {
    const [a] = await ask('Šta da kupim?');
    expect(a!.claims).toEqual(['opportunities']);
    expect(first(a!.answer)).toBe('Kasica ne bira akcije umesto vas — to bi bio investicioni savet; pokazuje šta može da proveri.');
    expect(a!.answer).toMatch(/zeleno .* od 12 akcija/);
    expect(a!.answer).toMatch(/U poslednjem izveštaju: JNJ: Raiffeisen/);
    expect(a!.removed).toEqual([]);
  });

  it('"Mogu li da kupim telefon od 80000 dinara?": compares the price with the free capital (code-computed)', async () => {
    const [a, b] = await ask('Mogu li da kupim telefon od 80000 dinara?', 'Mogu li da kupim auto od 2000000 dinara?');
    expect(a!.claims).toEqual(['budget']);
    expect(first(a!.answer)).toBe('Da, kupovina od 80.000 RSD staje u slobodan kapital do kraja meseca od 113.750 RSD; posle nje ostalo bi 33.750 RSD.');
    expect(first(b!.answer)).toBe('Ne bez diranja rezerve: 2.000.000 RSD je 1.886.250 RSD više od slobodnog kapitala do kraja meseca (113.750 RSD).');
    expect(a!.removed).toEqual([]);
    expect(b!.removed).toEqual([]);
  });

  it('"Kako sam prošao sa portfolijom?" (and Cyrillic) answers the result first', async () => {
    const [a, b] = await ask('Kako sam prošao sa portfolijom?', 'Како сам прошао са портфолијом?');
    expect(a!.claims).toEqual(['portfolio']);
    expect(first(a!.answer)).toMatch(/^Sa portfolijom ste u (plusu|minusu) .* USD \(.*%\)\.$/);
    expect(b!.claims).toEqual(['portfolio']);
    expect(first(b!.answer)).toMatch(/^Са портфолијом сте у (плусу|минусу)/);
  });

  it('a stock that is not in the data: says so, no invented price', async () => {
    const [a] = await ask('Da li da kupim Netflix?');
    expect(a!.claims).toEqual(['opportunities']);
    expect(first(a!.answer)).toBe('Netflix nije među 12 akcija u Kasica podacima, pa nemam ni cenu ni signal.');
    expect(a!.answer).not.toMatch(/Netflix[^.]*\d+[.,]\d+ USD/);
  });

  it('"A kod drugog brokera?" uses the amount from the previous answer, then from the report — never a default', async () => {
    const [x, y] = await ask('Koji broker je najjeftiniji za 300 USD?', 'A kod drugog brokera?');
    expect(first(x!.answer)).toMatch(/^Za kupovinu od 300 USD najjeftiniji broker sa dozvolom u Srbiji je Raiffeisen banka a\.d\. Beograd/);
    expect(y!.answer).toMatch(/^Kod drugih brokera, za istu kupovinu od 300 USD: XTB/);
    expect(y!.answer).toMatch(/XTB bi koštao 1,5 USD \(0,5%\), ali nema dozvolu u Srbiji/);
    const [z] = await ask('A koliko kod drugog brokera?');
    // No amount in the question or conversation → the amount of the latest report's purchase (JNJ, 553,86 USD).
    expect(z!.answer).toMatch(/za istu kupovinu od 553,86 USD/);
    expect(z!.answer).not.toMatch(/500 USD/);
  });
});
