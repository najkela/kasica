import { describe, expect, it } from 'vitest';
import { loadData } from '../src/data/load.js';
import { DISCLAIMER } from '../src/disclaimer.js';
import { createKasica } from '../src/runtime/kasica.js';
import { splitSentences } from '../src/agents/numbers.js';
import { checkText } from '../src/agents/numbers.js';
import { fixtureData } from './fixture-data.js';

const data = fixtureData();

describe('agent 5: report', () => {
  it('has exactly 5 cards in order, each with the sr+en disclaimer', async () => {
    const k = createKasica({ logDir: null, data });
    const r = await k.requestReport();
    expect(r.cards.map((c) => c.id)).toEqual(['budget', 'opportunities', 'broker', 'portfolio', 'main']);
    for (const c of r.cards) {
      expect(c.disclaimer).toContain(DISCLAIMER.sr);
      expect(c.disclaimer).toContain(DISCLAIMER.en);
    }
    expect(r.cards[0]!.headline).toMatch(/^Ostalo vam je 113\.750 RSD slobodnog kapitala; prekoračili ste plan za: Zabava \(\+31,8%\)/);
    expect(r.cards[1]!.headline).toMatch(/zelena na Kasica indikatoru/);
    expect(r.cards[2]!.headline).toMatch(/^JNJ: Raiffeisen banka a\.d\. Beograd, trošak .* za kupovinu od .* USD/);
    expect(r.cards[3]!.headline).toMatch(/^Vaše investicije su u (plusu|minusu)/);
    expect(r.cards[4]!.headline).toBe('Ovo je vaš izveštaj — kako mogu da pomognem?');
    expect(r.missingAgents).toEqual([]);
    expect(r.removedUnsourced).toEqual([]);
  });

  it('every numeric detail line has a source and asOf; fixture market data is flagged with a visible warning', async () => {
    const k = createKasica({ logDir: null, data });
    const r = await k.requestReport();
    for (const c of r.cards) {
      for (const d of c.details) if (typeof d.value === 'number') expect(d.source && d.asOf).toBeTruthy();
    }
    expect(r.cards[0]!.placeholderWarning).toBeUndefined(); // budget: synthetic data, no warning
    expect(r.cards[1]!.placeholderWarning).toMatch(/FIXTURE/); // fixture market data in tests
    expect(r.cards[4]!.placeholderWarning).toBeDefined();
  });

  it('with the committed market snapshot no card carries a warning', async () => {
    const k = createKasica({ logDir: null, data: loadData() });
    const r = await k.requestReport();
    expect(r.cards.map((c) => c.placeholderWarning).filter(Boolean)).toEqual([]);
    expect(r.cards.flatMap((c) => c.details).some((d) => d.placeholder)).toBe(false);
  });

  it('source check: an injected unsourced number is removed and logged', async () => {
    const k = createKasica({ logDir: null, data });
    const removedEvents: unknown[] = [];
    k.onEvent((e) => {
      if (e.type === 'budget.ready') {
        // Simulate a buggy/malicious tool: a number without a source, and advice with an invented number.
        (k.state.budget!.balance as { source?: string }).source = '';
        k.state.budget!.advice.push('Uštedećete tačno 98.765 RSD ako prestanete da jedete. Ovo je bez brojeva.');
      }
      if (e.type === 'source_check.removed') removedEvents.push(e.payload);
    });
    const r = await k.requestReport();
    const budget = r.cards[0]!;
    expect(budget.details.some((d) => d.label === 'Stanje na računu')).toBe(false);
    expect(budget.details.some((d) => typeof d.value === 'string' && d.value.includes('98.765'))).toBe(false);
    expect(budget.details.some((d) => d.value === 'Ovo je bez brojeva.')).toBe(true);
    expect(r.removedUnsourced).toEqual([
      'budget advice: "Uštedećete tačno ▇ RSD ako prestanete da jedete." — 1 unverified number(s) removed',
      'budget: "Stanje na računu" — number without a source removed',
    ]);
    expect(removedEvents).toHaveLength(1);
    expect(r.cards[4]!.details.some((d) => /Provera izvora uklonila je 2/.test(String(d.value)))).toBe(true);
  });

  it('English report and living/investment currencies', async () => {
    const k = createKasica({ logDir: null, data });
    Object.assign(k.state.settings, { lang: 'en', livingCurrency: 'EUR', investCurrency: 'RSD' });
    const r = await k.requestReport();
    expect(r.cards[0]!.headline).toMatch(/^You have 970\.73 EUR of free capital left/); // 113,750 ÷ 117.18
    expect(r.cards[3]!.details[0]!.unit).toBe('RSD');
    expect(r.cards[4]!.headline).toBe('This is your report — how can I help?');
    expect(k.state.budget!.advice[0]).toMatch(/^Entertainment is 31\.8% over the monthly plan/);
  });

  it('timeout: reports which agent is missing and still returns 5 cards', async () => {
    const k = createKasica({ logDir: null, data, config: { reportTimeoutMs: 300 } });
    k.ctx.mockRunner!.register('submit_brokers', () => ({ hang: true }));
    const events: string[] = [];
    k.onEvent((e) => events.push(e.type));
    const r = await k.requestReport();
    expect(r.missingAgents).toEqual(['brokers']);
    expect(r.cards).toHaveLength(5);
    expect(r.cards[2]!.missing).toBe(true);
    expect(r.cards[2]!.headline).toMatch(/brokers/);
    expect(events).toContain('report.timeout');
  });

  it('an agent that never submits is nudged once, then reported as failed (no need to wait for the timeout)', async () => {
    const k = createKasica({ logDir: null, data, config: { reportTimeoutMs: 60_000 } });
    let calls = 0;
    k.ctx.mockRunner!.register('submit_portfolio', () => {
      calls += 1;
      return { message: 'I think the portfolio is fine.' };
    });
    const t0 = Date.now();
    const r = await k.requestReport();
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(calls).toBe(2); // original + one nudge
    expect(r.missingAgents).toEqual(['portfolio']);
    expect(k.state.errors[0]).toMatchObject({ agent: 'portfolio', reason: 'ended without submit_portfolio' });
  });
});

describe('number check', () => {
  const allowed = new Set([113750, 31.8, 1815, 10, 299879]);
  it('accepts sr and en formatting and roundings of sourced numbers', () => {
    expect(checkText('Imate 113.750 RSD. Zabava je 31,8% iznad plana.', allowed).removed).toEqual([]);
    expect(checkText('You have 113,750 RSD and 10 days left. About 1,815 RSD.', allowed).removed).toEqual([]);
    expect(checkText('Roughly 300k? No: 299,879 RSD.', allowed).removed).toHaveLength(1);
  });
  it('removes sentences with invented numbers, ignores dates and tickers', () => {
    const r = checkText('Kupite 37 akcija. EMA55 i EMA76 rastu od 2026-11-20. Ostalo je 10 dana.', allowed);
    expect(r.removed.map((x) => x.numbers)).toEqual([['37']]);
    expect(r.text).toBe('EMA55 i EMA76 rastu od 2026-11-20. Ostalo je 10 dana.');
  });
});

describe('agent 5: chat (question.asked → specialists react by domain)', () => {
  it('a budget question is claimed by the budget agent only and answered with sourced numbers', async () => {
    const k = createKasica({ logDir: null, data });
    await k.requestReport();
    const a = await k.ask('Koliko mogu da uštedim do kraja meseca?');
    expect(k.state.chat[0]!.claims).toEqual(['budget']);
    expect(a).toContain('Do kraja meseca trebalo bi da vam ostane oko 113.750 RSD slobodnog kapitala.');
    expect(a).toContain(DISCLAIMER.sr);
    expect(a).toContain(DISCLAIMER.en);
    // 5–10 sentences: answer, numbers with comparisons (plan, previous month), meaning, one suggested next question.
    const body = a.split('\n\n')[0]!;
    const sentences = splitSentences(body);
    expect(sentences.length).toBeGreaterThanOrEqual(5);
    expect(sentences.length).toBeLessThanOrEqual(10);
    expect(body).toMatch(/plan je/);
    expect(body).toMatch(/u istim danima prošlog meseca bila je 29\.817 RSD/);
    expect(body).toMatch(/Možete pitati i:/);
    expect(k.state.chat[0]!.removed).toEqual([]);
  });

  it('remembers the conversation: "a koliko kod drugog brokera?" reuses the amount and lists the other brokers', async () => {
    const k = createKasica({ logDir: null, data });
    await k.requestReport();
    await k.ask('Koji broker je najjeftiniji za 300 USD?');
    const a = await k.ask('A koliko kod drugog?');
    expect(k.state.chat[1]!.claims).toEqual(['brokers']); // follow-up with no domain word → previous specialist takes it
    expect(a).toMatch(/^Kod drugih brokera, za istu kupovinu od 300 USD: XTB bi koštao 1,5 USD/);
    expect(a).toMatch(/Za kupovinu od 300 USD najjeftiniji broker sa dozvolom u Srbiji je Raiffeisen banka a\.d\. Beograd/);
    expect(k.state.chat[1]!.removed).toEqual([]);
    // An unrelated question right after is not treated as a follow-up.
    const w = await k.ask('Kakvo je vreme sutra?');
    expect(k.state.chat[2]!.claims).toEqual([]);
    expect(w).toMatch(/evo u čemu mogu da pomognem/);
  });

  it('a broker question with an amount goes to the brokers agent; a mixed question to two agents', async () => {
    const k = createKasica({ logDir: null, data });
    const a = await k.ask('Koji broker je najjeftiniji za 300 USD?');
    expect(k.state.chat[0]!.claims).toEqual(['brokers']);
    expect(a).toMatch(/^Za kupovinu od 300 USD najjeftiniji broker sa dozvolom u Srbiji je Raiffeisen banka a\.d\. Beograd/);
    expect(a).toMatch(/XTB bi koštao 1,5 USD \(0,5%\), ali nema dozvolu u Srbiji/);
    await k.ask('Kakav je moj portfolio i koliko trošim na hranu?');
    expect([...k.state.chat[1]!.claims].sort()).toEqual(['budget', 'portfolio']);
  });

  it('a question outside every domain is answered by agent 5 alone', async () => {
    const k = createKasica({ logDir: null, data });
    const a = await k.ask('Zdravo!');
    expect(k.state.chat[0]!.claims).toEqual([]);
    expect(a).toMatch(/evo u čemu mogu da pomognem/);
    expect(a).toMatch(/Na primer: „Koliko mogu da uštedim do kraja meseca\?”/);
    expect(k.state.chat[0]!.removed).toEqual([]);
  });

  it('a question in Cyrillic is recognised and answered in Cyrillic; names, tickers and currencies stay Latin', async () => {
    const k = createKasica({ logDir: null, data });
    const a = await k.ask('Који брокер је најјефтинији за 300 USD?');
    expect(k.state.chat[0]!.claims).toEqual(['brokers']);
    expect(a).toMatch(/За куповину од 300 USD најјефтинији брокер са дозволом у Србији је Raiffeisen banka a\.d\. Beograd/);
    expect(a).toMatch(/Raiffeisen banka a\.d\. Beograd/);
    expect(a).toContain('Ово није финансијски савет.');
    expect(a).toContain(DISCLAIMER.en);
    const b = await k.ask('Колико могу да уштедим до краја месеца?');
    expect(k.state.chat[1]!.claims).toEqual(['budget']);
    expect(b).toMatch(/^До краја месеца требало би да вам остане око 113\.750 RSD слободног капитала\./);
    const c = await k.ask('Како стоји мој портфолио и колико трошим на храну?');
    expect([...k.state.chat[2]!.claims].sort()).toEqual(['budget', 'portfolio']);
    expect(splitSentences(c.split('\n\n')[0]!).length).toBeLessThanOrEqual(10);
    // Serbian text is all Cyrillic; only names, tickers and currency codes (KO, USD, RSD) stay Latin.
    expect(c.split('\n\n')[0]).not.toMatch(/[a-zčćšžđ]{3,}/);
  });

  it('an unrecognised question after other questions gets its own answer, not a previous one', async () => {
    const k = createKasica({ logDir: null, data });
    await k.ask('How is my portfolio doing?');
    const a = await k.ask('Kakvo je vreme sutra?');
    expect(k.state.chat[1]!.claims).toEqual([]);
    expect(a).toMatch(/^Nisam siguran na šta se pitanje odnosi/);
    expect(a).not.toMatch(/portfolio is worth/);
  });

  it('an English question gets an English answer even when the app language is Serbian', async () => {
    const k = createKasica({ logDir: null, data });
    const a = await k.ask('How much can I save by the end of the month?');
    expect(k.state.chat[0]!.lang).toBe('en');
    expect(k.state.chat[0]!.claims).toEqual(['budget']);
    expect(a).toMatch(/^By the end of the month you should have about 113,750 RSD of free capital\./);
    expect(a).toMatch(/You could also ask:/);
  });

  it('an invented number in a chat answer is removed', async () => {
    const k = createKasica({ logDir: null, data });
    k.ctx.mockRunner!.register('answer_client', (v) =>
      v.called.includes('get_specialist_answers')
        ? v.called.includes('answer_client')
          ? { message: 'ok' }
          : { call: 'answer_client', args: { text: 'Garantovan prinos je 42%. Pitajte šta god želite.' } }
        : { call: 'get_specialist_answers' },
    );
    const a = await k.ask('Zdravo');
    expect(a).not.toContain('42%');
    expect(a).toContain('Pitajte šta god želite.');
    expect(k.state.chat[0]!.removed[0]).toBe('"Garantovan prinos je ▇%." — 1 unverified number(s) removed'); // never displays the invented number
  });
});

describe('review regressions', () => {
  it('numbers the model passes as tool arguments are not accepted as facts', async () => {
    const { recording } = await import('../src/agents/chat.js');
    const { codeTool } = await import('../src/agents/tools.js');
    const facts = new Set<number>();
    const echo = codeTool('trade_cost', 'echo', { amount: { type: 'number' } }, ['amount'], ({ amount }) => ({ tradeAmount: amount, cost: amount * 0.005 }));
    await recording([echo], () => facts)[0]!.invoke({ amount: 98765 });
    expect(facts.has(98765)).toBe(false);
    expect(facts.has(493.825)).toBe(true);
    expect(checkText('You can save 98765 RSD.', facts).removed).toHaveLength(1);
  });

  it('number check catches glued, space-grouped and non-ASCII digits; constants are not a free pass', () => {
    const allowed = new Set([12, 41234.5]);
    for (const s of ['You can save RSD98765 this month.', 'Save x98765.', 'Save 12 500 RSD.', 'Save ９８７６ RSD.', 'Save ٩٨٧٦ RSD.', 'Kupite 3 akcije.']) {
      expect(checkText(s, allowed).removed, s).toHaveLength(1);
    }
    expect(checkText('EMA55 i EMA76 rastu.', allowed).removed).toEqual([]);
  });

  it('a judge that never submits still publishes a code-built report and a chat answer (no hang)', async () => {
    const k = createKasica({ logDir: null, data });
    k.ctx.mockRunner!.register('submit_report', () => ({ message: 'I will not call the tool.' }));
    k.ctx.mockRunner!.register('answer_client', () => ({ message: 'nope' }));
    const r = await k.requestReport();
    expect(r.cards).toHaveLength(5);
    expect(r.cards[0]!.comment).toBeUndefined();
    expect(k.state.errors.some((e) => e.agent === 'judge')).toBe(true);
    const a = await k.ask('Koliko mogu da uštedim?');
    expect(a).toContain('113.750 RSD');
  });

  it('a stalled judge is covered by its own timeout', async () => {
    const k = createKasica({ logDir: null, data, config: { reportTimeoutMs: 300 } });
    k.ctx.mockRunner!.register('submit_report', () => ({ hang: true }));
    const r = await k.requestReport();
    expect(r.cards).toHaveLength(5);
  });

  it('candidates: one submission + one resize + one counter-proposal = version 3', async () => {
    const k = createKasica({ logDir: null, data });
    await k.requestReport();
    const tool = k.ctx.api.resolveParticipant(k.ctx.ids.opportunities!) as unknown as { getTools(): { name: string }[] };
    expect(tool.getTools().some((t) => t.name === 'submit_candidates')).toBe(true);
    expect(k.state.candidatesVersion).toBe(3);
  });
});
