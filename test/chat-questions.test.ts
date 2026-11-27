import { describe, expect, it } from 'vitest';
import { budgetTopic, purchaseOfThing, rejectionQuestion, stockCostQuestion, stockMentions, wantsStockPick, wantsTopSpending } from '../src/agents/intent.js';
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

describe('chat: negotiation reasons, purchase cost, where the money goes, a trip in EUR', () => {
  it('understands the four question types (Latin and Cyrillic)', () => {
    expect(rejectionQuestion('Zašto je KO odbijena?')).toEqual({ symbols: ['KO'] });
    expect(rejectionQuestion('Зашто је NVDA одбијена?')).toEqual({ symbols: ['NVDA'] });
    expect(rejectionQuestion('Koliko košta kupovina KO?')).toBeUndefined();
    expect(stockCostQuestion('Koliko košta kupovina KO?')).toEqual({ symbol: 'KO' });
    expect(stockCostQuestion('Koliko košta kupovina KO za 500 USD?')).toEqual({ symbol: 'KO', amount: 500 });
    expect(wantsTopSpending('Gde mi ode najviše para?')).toBe(true);
    expect(wantsTopSpending('Где ми оде највише пара?')).toBe(true);
    expect(budgetTopic('Gde mi ode najviše para?')).toEqual({ kind: 'top' });
    expect(purchaseOfThing('Mogu li na more za 600 evra?')).toEqual({ amount: 600, currency: 'EUR' });
    expect(purchaseOfThing('море за 600 евра')).toEqual({ amount: 600, currency: 'EUR' });
  });

  it('"Zašto je X odbijena?" quotes the real reasons from the negotiation, by round and agent', async () => {
    const k = createKasica({ logDir: null, data: fixtureData() });
    await k.requestReport();
    const steps = k.state.negotiation.steps;
    const reason = (sym: string, by: string) => steps.flatMap((st) => st.rejections).find((r) => r.symbol === sym && r.by === by)!.reason;

    const nvda = await k.askDetailed('Zašto je NVDA odbijena?');
    expect(nvda.turn.claims).toEqual(['opportunities']);
    const r = reason('NVDA', 'brokers');
    expect(first(nvda.answer)).toBe(`NVDA je odbijena u krugu 0; odbio ju je agent Brokeri: ${r.charAt(0).toLowerCase()}${r.slice(1)}`);
    expect(nvda.turn.removed).toEqual([]);

    // GOOGL: rejected by both agents in round 0 — both reasons are given.
    const googl = await k.askDetailed('Zašto je GOOGL odbijena?');
    expect(googl.answer).toContain(reason('GOOGL', 'budget').slice(1));
    expect(googl.answer).toContain(reason('GOOGL', 'brokers').slice(1));

    // JNJ: rejected in round 0, proposed again in round 1 and passed.
    const jnj = await k.askDetailed('Zašto je JNJ odbijena?');
    expect(first(jnj.answer)).toMatch(/^JNJ je odbijena u krugu 0; odbio ju je agent Brokeri: kod brokera Raiffeisen/);
    expect(jnj.answer).toMatch(/U krugu 1 predložena je ponovo \(3 kom\. = 553,86 USD\) i prošla je obe provere\./);

    // A symbol that was never proposed is not described as rejected.
    const red = k.state.candidates.find((c) => c.indicator.signal === 'red')!.symbol;
    const x = await k.askDetailed(`Zašto je ${red} odbijena?`);
    expect(first(x.answer)).toBe(`${red} nije odbijena — nije ni bila predložena, jer je crvena (opada) na Kasica indikatoru.`);
  });

  it('"Koliko košta kupovina KO?" starts with the cost at the licensed broker, then says which amount it is for', async () => {
    const [ko, jnj, ko500] = await ask('Koliko košta kupovina KO?', 'Koliko košta kupovina JNJ?', 'Koliko košta kupovina KO za 500 USD?');
    expect(ko!.claims).toEqual(['brokers']);
    expect(first(ko!.answer)).toMatch(/^Kupovina KO za 71,77 USD košta 11,51 USD \(16,04%.*\) kod brokera Raiffeisen banka a\.d\. Beograd, najjeftinijeg sa dozvolom u Srbiji\.$/);
    expect(ko!.answer).toMatch(/za jednu akciju po poslednjoj ceni/);
    expect(ko!.answer).toMatch(/XTB bi koštao .* nema dozvolu u Srbiji/);
    // JNJ was proposed in round 1 → the cost of that proposal.
    expect(first(jnj!.answer)).toMatch(/^Kupovina JNJ za 553,86 USD košta 11,51 USD \(2,08%/);
    expect(jnj!.answer).toMatch(/iznos iz predloga u krugu 1 pregovora: 3 kom\./);
    expect(first(ko500!.answer)).toMatch(/^Kupovina KO za 500 USD košta 11,51 USD \(2,3%/);
    for (const a of [ko, jnj, ko500]) expect(a!.removed).toEqual([]);
  });

  it('"Gde mi ode najviše para?" names the largest items first', async () => {
    const [a, cyr] = await ask('Gde mi ode najviše para?', 'Где ми оде највише пара?');
    expect(a!.claims).toEqual(['budget']);
    expect(first(a!.answer)).toBe(
      'Ovog meseca (do 2026-11-20) najviše novca vam je otišlo na: Kirija (stan, Vračar) 70.000 RSD (55,6%), Hrana i suplementi 17.498 RSD (13,9%), Komunalije i struja 12.500 RSD (9,9%).',
    );
    expect(cyr!.claims).toEqual(['budget']);
    expect(a!.removed).toEqual([]);
  });

  it('"more za 600 evra" converts at the NBS rate and compares with the free capital', async () => {
    const [a, b, big] = await ask('Mogu li na more za 600 evra?', 'море за 600 евра', 'Mogu li na more za 2000 evra?');
    expect(a!.claims).toEqual(['budget']);
    expect(first(a!.answer)).toBe('Da, 600 EUR (70.308 RSD po srednjem kursu NBS od 117,18) staje u slobodan kapital do kraja meseca od 113.750 RSD; posle toga ostalo bi 43.442 RSD.');
    expect(first(b!.answer)).toMatch(/^Да, 600 EUR \(70\.308 RSD/);
    expect(first(big!.answer)).toMatch(/^Ne bez diranja rezerve: 2\.000 EUR \(234\.360 RSD .*\) je 120\.610 RSD više od slobodnog kapitala do kraja meseca \(113\.750 RSD\)\.$/);
    for (const x of [a, b, big]) expect(x!.removed).toEqual([]);
  });
});
