import { DATA_NOT_ADVICE, DISCLAIMER_BOTH } from '../disclaimer.js';
import { CATEGORY_LABEL, fmt } from '../format.js';
import type { KasicaContext } from '../runtime/context.js';
import { convert, RULE_NUMBERS } from '../tools/allocation.js';
import {
  isFixtureSource, type CardId, type Currency, type DetailLine, type Lang, type Report, type ReportCard, type Sourced,
  type SpecialistKey,
} from '../types.js';
import { checkText, collectNumbers, redacted } from './numbers.js';
import { rejectionLog } from '../tools/negotiation.js';

const T = {
  sr: {
    titles: { budget: 'Budžet', opportunities: 'Prilike', broker: 'Broker', portfolio: 'Portfolio', main: 'Kasica' },
    missing: (a: string) => `Agent „${a}” nije odgovorio na vreme — ova kartica je prazna.`,
    placeholder: '⚠ Tržišni podaci su generisani (FIXTURE) jer nema snimka Alpha Vantage — to nisu stvarne cene.',
    budget: (left: string, over: string | undefined) =>
      over ? `Ostalo vam je ${left} slobodnog kapitala; prekoračili ste plan za: ${over} — prilagodite plan.` : `Ostalo vam je ${left} slobodnog kapitala; sve kategorije su u planu.`,
    opp: (s: string | undefined) =>
      s ? `${s} je zelena na Kasica indikatoru — proverite da li vas zanima. ${DATA_NOT_ADVICE.sr}` : `Nijedna zelena akcija nije prošla proveru budžeta i troškova. ${DATA_NOT_ADVICE.sr}`,
    broker: (s: string, b: string, amount: string, cost: string, pct: string) => `${s}: ${b}, trošak ${cost} (${pct}%) za kupovinu od ${amount}`,
    brokerNoneLicensed: 'Nijedna kupovina ne prolazi proveru troškova kod brokera sa dozvolom u Srbiji.',
    negotiation: { initial: 'predlog', larger_amount: 'novi predlog — veći iznos', other_candidate: 'novi predlog — drugi kandidat' },
    split: (inv: string, n: number, per: string) =>
      n > 1 ? `50% slobodnog kapitala (${inv} USD) podeljeno na ${n} pozicije = ${per} USD po poziciji` : `ceo iznos od 50% slobodnog kapitala (${inv} USD) za jednu poziciju`,
    splitLabel: 'podela',
    round: 'Krug', rejectedBy: 'odbio', shares: 'kom.', outcome: 'Ishod pregovora', why: 'Zašto',
    agentName: { budget: 'Budžet', brokers: 'Brokeri' },
    partial: ' (samo provizija)',
    brokerNone: 'Nema predloga za kupovinu, pa nema ni izbora brokera.',
    portfolio: (up: boolean, pct: string, amt: string) => `Vaše investicije su ${up ? 'u plusu' : 'u minusu'} ${pct}% i ${amt}.`,
    main: 'Ovo je vaš izveštaj — kako mogu da pomognem?',
    removed: (n: number) => `Provera izvora uklonila je ${n} podatak(a) bez izvora.`,
  },
  en: {
    titles: { budget: 'Budget', opportunities: 'Opportunities', broker: 'Broker', portfolio: 'Portfolio', main: 'Kasica' },
    missing: (a: string) => `Agent "${a}" did not answer in time — this card is empty.`,
    placeholder: '⚠ Market data is generated (FIXTURE) because there is no Alpha Vantage snapshot — these are not real prices.',
    budget: (left: string, over: string | undefined) =>
      over ? `You have ${left} of free capital left; you overspent on: ${over} — adjust your plan.` : `You have ${left} of free capital left; all categories are within plan.`,
    opp: (s: string | undefined) =>
      s ? `${s} shows green on the Kasica indicator — check whether it interests you. ${DATA_NOT_ADVICE.en}` : `No green stock passed the budget and cost checks. ${DATA_NOT_ADVICE.en}`,
    broker: (s: string, b: string, amount: string, cost: string, pct: string) => `${s}: ${b}, cost ${cost} (${pct}%) for a ${amount} purchase`,
    brokerNoneLicensed: 'No purchase passes the cost check at brokers licensed in Serbia.',
    negotiation: { initial: 'proposal', larger_amount: 'new proposal — larger amount', other_candidate: 'new proposal — another candidate' },
    split: (inv: string, n: number, per: string) =>
      n > 1 ? `50% of free capital (${inv} USD) split between ${n} positions = ${per} USD per position` : `the whole 50% of free capital (${inv} USD) for one position`,
    splitLabel: 'split',
    round: 'Round', rejectedBy: 'rejected by', shares: 'sh.', outcome: 'Negotiation outcome', why: 'Why',
    agentName: { budget: 'Budget', brokers: 'Brokers' },
    partial: ' (commission only)',
    brokerNone: 'No purchase is proposed, so there is no broker choice.',
    portfolio: (up: boolean, pct: string, amt: string) => `Your investments are ${up ? 'up' : 'down'} ${pct}% and ${amt}.`,
    main: 'This is your report — how can I help?',
    removed: (n: number) => `The source check removed ${n} item(s) without a source.`,
  },
} as const;

const money = (s: Sourced<number>, cur: Currency, lang: Lang) => `${fmt(s.value, lang)} ${cur}`;

function line(label: string, s: Sourced<unknown> | undefined, unit?: string): DetailLine {
  if (!s) return { label, value: null, unit };
  const v = s.value;
  return {
    label,
    value: typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' ? v : v === null ? null : String(v),
    unit,
    source: s.source,
    asOf: s.asOf,
    placeholder: typeof s.source === 'string' ? isFixtureSource(s.source) : false,
  };
}

const textLine = (label: string, text: string): DetailLine => ({ label, value: text });

export type Draft = { cards: ReportCard[]; removed: string[]; allowed: Set<number> };

/** Code-built cards (numbers only from Sourced values) + source check. The model only adds comments. */
export function buildDraft(ctx: KasicaContext, missing: SpecialistKey[]): Draft {
  const s = ctx.state;
  const { lang, livingCurrency, investCurrency } = s.settings;
  const t = T[lang];
  const fx = s.fx;
  const removed: string[] = [];
  const allowed = collectNumbers({ b: s.budget, c: s.candidates, br: s.brokerAnalysis, cc: s.candidateCosts, p: s.portfolio, fx });
  for (const n of s.reportFacts) allowed.add(n);
  for (const n of RULE_NUMBERS) allowed.add(n);

  const living = (x: Sourced<number>) => convert(x, 'RSD', livingCurrency, fx);
  const invest = (x: Sourced<number>) => convert(x, 'USD', investCurrency, fx);
  /** Agents' free text: keep only sentences whose numbers are backed. */
  const clean = (where: string, text: string) => {
    const r = checkText(text, allowed);
    for (const x of r.removed) removed.push(redacted(x, where));
    return r.text;
  };
  const card = (id: CardId, headline: string, details: DetailLine[], miss = false): ReportCard => ({
    id,
    title: t.titles[id],
    headline,
    details,
    missing: miss || undefined,
    disclaimer: DISCLAIMER_BOTH,
  });

  // 1. Budget
  let budgetCard: ReportCard;
  if (s.budget) {
    const b = s.budget;
    const free = living(b.projectedFreeCapital);
    const over = b.categories.filter((c) => c.deviationPct.value > 0).sort((a, z) => z.deviationPct.value - a.deviationPct.value);
    const overTxt = over.length
      ? over.map((c) => `${CATEGORY_LABEL[c.category]?.[lang] ?? c.category} (+${fmt(c.deviationPct.value, lang)}%)`).join(', ')
      : undefined;
    const details: DetailLine[] = [
      line(lang === 'sr' ? 'Stanje na računu' : 'Account balance', living(b.balance), livingCurrency),
      line(lang === 'sr' ? 'Projektovani slobodan kapital do kraja meseca' : 'Projected free capital at month end', free, livingCurrency),
      line(lang === 'sr' ? 'Preostalo dana u mesecu' : 'Days left in month', b.daysLeft),
      ...b.categories.flatMap((c) => {
        const name = CATEGORY_LABEL[c.category]?.[lang] ?? c.category;
        return [
          line(`${name} — ${lang === 'sr' ? 'potrošeno' : 'spent'}`, living(c.spent), livingCurrency),
          line(`${name} — plan`, living(c.plan), livingCurrency),
          line(`${name} — ${lang === 'sr' ? 'odstupanje od plana' : 'deviation from plan'}`, c.deviationPct, '%'),
        ];
      }),
      ...b.fixedCosts.map((f) => line(`${f.name} — ${lang === 'sr' ? 'plaćeno' : 'paid'}`, f.paid)),
      line(lang === 'sr' ? `Varijabilna potrošnja, isti dani ${b.previousMonth.month}` : `Variable spend, same days ${b.previousMonth.month}`, living(b.previousMonth.variableSpent), livingCurrency),
      line(lang === 'sr' ? 'Promena u odnosu na prošli mesec' : 'Change vs last month', b.previousMonth.changePct, '%'),
      ...b.advice.map((a) => clean('budget advice', a)).filter(Boolean).map((a) => textLine(lang === 'sr' ? 'Savet' : 'Advice', a)),
    ];
    budgetCard = card('budget', t.budget(money(free, livingCurrency, lang), overTxt), details);
  } else budgetCard = card('budget', t.missing('budget'), [], true);

  // 2. Opportunities
  let oppCard: ReportCard;
  const proposed = s.candidates.filter((c) => c.status === 'proposed');
  if (s.candidates.length) {
    const shown = [...proposed, ...s.candidates.filter((c) => c.status === 'rejected')];
    const details: DetailLine[] = shown.flatMap((c) => {
      const d: DetailLine[] = [
        textLine(`${c.symbol} — status`, c.status === 'proposed' ? (lang === 'sr' ? 'predlog' : 'proposed') : lang === 'sr' ? 'odbijeno' : 'rejected'),
        line(`${c.symbol} — ${lang === 'sr' ? 'Kasica signal' : 'Kasica signal'}`, { value: c.indicator.signal, source: c.indicator.sig1.source, asOf: c.indicator.sig1.asOf }),
        line(`${c.symbol} — sig1`, c.indicator.sig1),
        line(`${c.symbol} — sig1 (${lang === 'sr' ? 'juče' : 'previous bar'})`, c.indicator.sig1Prev),
        line(`${c.symbol} — ${lang === 'sr' ? 'validnih barova' : 'valid bars'}`, { value: c.indicator.validBars, source: c.indicator.sig1.source, asOf: c.indicator.sig1.asOf }),
        line(`${c.symbol} — ${lang === 'sr' ? 'poslednja cena' : 'last close'}`, invest(c.lastClose), investCurrency),
        line(`${c.symbol} — ${lang === 'sr' ? 'promena 30 dana' : '30-day change'}`, c.change30dPct, '%'),
        line(`${c.symbol} — ${lang === 'sr' ? 'volatilnost 20 dana' : '20-day volatility'}`, c.volatility20dPct, '%'),
      ];
      if (c.position) {
        d.push(line(`${c.symbol} — ${lang === 'sr' ? 'količina' : 'quantity'}`, c.position.qty));
        d.push(line(`${c.symbol} — ${lang === 'sr' ? 'iznos pozicije' : 'position size'}`, invest(c.position.amount), investCurrency));
      }
      for (const r of c.rejections) d.push(textLine(`${c.symbol} — ${lang === 'sr' ? 'odbio' : 'rejected by'} ${r.by}`, clean(`rejection ${c.symbol}`, r.reason)));
      const why = clean(`reasoning ${c.symbol}`, c.reasoning);
      if (why) d.push(textLine(`${c.symbol} — ${lang === 'sr' ? 'obrazloženje' : 'reasoning'}`, why));
      return d;
    });
    // Negotiation between agents 2, 1 and 3: proposal → rejection with reason → new proposal → outcome.
    const neg: DetailLine[] = [];
    const f = (x: number) => fmt(x, lang);
    for (const st of s.negotiation.steps) {
      if (st.split) neg.push(textLine(`${t.round} ${st.round} — ${t.splitLabel}`, t.split(f(st.split.investable.value), st.split.positions, f(st.split.perPosition.value))));
      neg.push(textLine(`${t.round} ${st.round} — ${t.negotiation[st.kind]}`, st.proposals.map((p) => `${p.symbol} ${f(p.qty.value)} ${t.shares} = ${f(p.amount.value)} USD`).join('; ') || '—'));
      for (const r of st.rejections) neg.push(textLine(`${t.round} ${st.round} — ${t.rejectedBy} ${t.agentName[r.by]}: ${r.symbol}`, r.reason));
    }
    if (s.negotiation.outcome) neg.push(textLine(t.outcome, s.negotiation.outcome.explanation));
    details.unshift(...neg);
    details.push(textLine(lang === 'sr' ? 'Napomena o indikatoru' : 'Indicator note', s.candidates[0]!.indicator.note));
    oppCard = card('opportunities', t.opp(proposed.map((c) => c.symbol).join(', ') || undefined), details);
  } else oppCard = card('opportunities', t.missing('opportunities'), [], true);

  // 3. Broker
  let brokerCard: ReportCard;
  if (s.brokerAnalysis) {
    const sr = lang === 'sr';
    const top = proposed[0];
    const cc = top ? s.candidateCosts.find((x) => x.symbol === top.symbol) : undefined;
    const details: DetailLine[] = [];
    let headline: string = t.brokerNone;
    if (top && cc) {
      const price = invest(top.lastClose);
      const amount = invest(cc.cost.tradeAmount);
      const cost = invest(cc.cost.cost);
      headline =
        t.broker(top.symbol, cc.brokerName, money(amount, investCurrency, lang), money(cost, investCurrency, lang), fmt(cc.cost.costPct.value, lang)) +
        (cc.cost.fxFeeNotPublished ? t.partial : '') +
        '.';
      details.push(
        line(`${top.symbol} — ${sr ? 'cena' : 'price'}`, price, investCurrency),
        line(`${top.symbol} — ${sr ? 'iznos kupovine' : 'trade amount'}`, amount, investCurrency),
        line(`${cc.brokerName} — ${sr ? 'ukupni trošak (broker sa dozvolom u Srbiji)' : 'total cost (broker licensed in Serbia)'}`, cost, investCurrency),
        line(`${cc.brokerName} — ${sr ? 'trošak kao % kupovine' : 'cost as % of trade'}`, cc.cost.costPct, '%'),
      );
      const ref = cc.unlicensedReference;
      if (ref) {
        const label = sr ? 'bez dozvole u Srbiji, samo za poređenje (ne ulazi u odluku)' : 'not licensed in Serbia, for comparison only (not part of the decision)';
        details.push(line(`${ref.brokerName} — ${label}`, invest(ref.cost.cost), investCurrency), line(`${ref.brokerName} — %`, ref.cost.costPct, '%'));
      }
    } else if (s.negotiation.outcome?.result === 'none') {
      headline = t.brokerNoneLicensed;
      details.push(textLine(t.why, s.negotiation.outcome.explanation));
    }
    for (const b of s.brokerAnalysis) {
      details.push(line(`${b.name} — ${sr ? 'dozvola u Srbiji' : 'licensed in Serbia'}`, b.licensedInSerbia));
      details.push(line(`${b.name} — ${sr ? 'član Fonda za zaštitu investitora' : 'investor protection fund member'}`, b.investorProtectionFund));
      details.push(textLine(`${b.name} — regulator`, b.regulator));
      if (b.feeStatus === 'published') {
        details.push(line(`${b.name} — ${sr ? 'provizija' : 'commission'}`, b.commissionPercent, '%'));
        details.push(line(`${b.name} — ${sr ? 'minimalna provizija' : 'minimum commission'}`, b.commissionMinimum, b.commissionMinimum.currency));
      } else {
        details.push(textLine(`${b.name} — ${sr ? 'naknade' : 'fees'}`, b.feeNote));
      }
      details.push(line(`${b.name} — ${sr ? 'vođenje računa (godišnje, % vrednosti)' : 'custody (per year, % of value)'}${b.custodyAnnualPct.plusVat ? (sr ? ' + PDV' : ' + VAT') : ''}`, b.custodyAnnualPct, '%'));
      details.push(line(`${b.name} — ${sr ? 'konverzija valute' : 'FX conversion'}`, b.fxConversionPct, '%'));
      const sample = b.sampleCosts.find((c) => c.tradeAmount.value === 500);
      if (sample) details.push(line(`${b.name} — ${sr ? 'trošak kupovine' : 'cost of a'} ${fmt(sample.tradeAmount.value, lang)} USD`, sample.costPct, '%'));
      details.push(textLine(`${b.name} — ${sr ? 'izvor tarife' : 'tariff source'}`, `${b.tariff.title} — ${b.tariff.url}`));
      if (b.riskyTools.length) details.push(textLine(`${b.name} — ${sr ? 'rizični alati' : 'risky tools'}`, b.riskyTools.join(', ')));
      const note = clean(`broker comment ${b.id}`, b.comment);
      if (note) details.push(textLine(`${b.name} — ${sr ? 'komentar' : 'comment'}`, note));
    }
    brokerCard = card('broker', headline, details);
  } else brokerCard = card('broker', t.missing('brokers'), [], true);

  // 4. Portfolio
  let pfCard: ReportCard;
  if (s.portfolio) {
    const p = s.portfolio;
    const cur = p.currency;
    const details: DetailLine[] = [
      line(lang === 'sr' ? 'Ukupno uloženo' : 'Total cost', p.totalCost, cur),
      line(lang === 'sr' ? 'Trenutna vrednost' : 'Current value', p.totalValue, cur),
      line(lang === 'sr' ? 'Dobit/gubitak' : 'Profit/loss', p.totalPl, cur),
      line(lang === 'sr' ? 'Dobit/gubitak %' : 'Profit/loss %', p.totalPlPct, '%'),
      ...p.positions.flatMap((x) => [
        line(`${x.symbol}${x.demo ? ' (demo)' : ''} — ${lang === 'sr' ? 'količina' : 'quantity'}`, x.qty),
        line(`${x.symbol} — ${lang === 'sr' ? 'kupovna cena' : 'buy price'} (${x.buyDate})`, x.buyPrice, cur),
        line(`${x.symbol} — ${lang === 'sr' ? 'poslednja cena' : 'last close'}`, x.lastClose, cur),
        line(`${x.symbol} — P/L`, x.pl, cur),
        line(`${x.symbol} — P/L %`, x.plPct, '%'),
      ]),
    ];
    const note = clean('portfolio comment', p.comment);
    if (note) details.push(textLine(lang === 'sr' ? 'Komentar' : 'Comment', note));
    pfCard = card('portfolio', t.portfolio(p.totalPl.value >= 0, fmt(Math.abs(p.totalPlPct.value), lang), money({ ...p.totalPl, value: Math.abs(p.totalPl.value) }, cur, lang)), details);
  } else pfCard = card('portfolio', t.missing('portfolio'), [], true);

  const cards = [budgetCard, oppCard, brokerCard, pfCard, card('main', t.main, [])];

  // Source check: any number without a source is removed and logged.
  for (const c of cards) {
    c.details = c.details.filter((d) => {
      if (typeof d.value === 'number' && (!d.source || !d.asOf)) {
        removed.push(`${c.id}: "${d.label}" — number without a source removed`);
        return false;
      }
      return true;
    });
    if (c.details.some((d) => d.placeholder)) c.placeholderWarning = t.placeholder;
    for (const d of c.details) if (typeof d.value === 'number') allowed.add(d.value).add(Math.abs(d.value));
  }
  void missing;
  return { cards, removed, allowed };
}

/** Attach the judge's (validated) comments, the main summary and the removal log. */
export function finalizeReport(ctx: KasicaContext, reportId: string, missing: SpecialistKey[], draft: Draft, comments: Record<string, string>): Report {
  const { lang } = ctx.state.settings;
  const removed = [...draft.removed];
  for (const c of draft.cards) {
    const raw = comments[c.id];
    if (!raw) continue;
    const r = checkText(String(raw), draft.allowed);
    for (const x of r.removed) removed.push(redacted(x, `judge ${c.id}`));
    if (r.text) c.comment = r.text;
  }
  const main = draft.cards.find((c) => c.id === 'main')!;
  if (missing.length) main.details.push(textLine(lang === 'sr' ? 'Nedostaju agenti' : 'Missing agents', missing.join(', ')));
  if (removed.length) main.details.push(textLine(lang === 'sr' ? 'Provera izvora' : 'Source check', T[lang].removed(removed.length)));
  if (draft.cards.some((c) => c.placeholderWarning)) main.placeholderWarning = T[lang].placeholder;
  return {
    id: reportId,
    cards: draft.cards,
    removedUnsourced: removed,
    missingAgents: missing,
    rejections: [...ctx.state.rejections],
    rejectionLog: rejectionLog(ctx.state.negotiation, ctx.state.rejections),
    negotiation: ctx.state.negotiation,
    createdAt: new Date().toISOString(),
  };
}

/** Compact view of the draft for the model (no source strings — saves tokens). */
export function draftForModel(draft: Draft) {
  return draft.cards.map((c) => ({
    id: c.id,
    title: c.title,
    headline: c.headline,
    facts: c.details.map((d) => `${d.label}: ${d.value ?? '—'}${d.unit ? ` ${d.unit}` : ''}`),
  }));
}
