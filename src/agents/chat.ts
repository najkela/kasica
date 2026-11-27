import { SituationSpecification, type SituationContext, type SituationHandler, type Tool } from '@mozaik-ai/core';
import { DATA_NOT_ADVICE, DISCLAIMER } from '../disclaimer.js';
import { CATEGORY_LABEL, fmt, langOf } from '../format.js';
import { publish, type KasicaContext } from '../runtime/context.js';
import { EV } from '../runtime/events.js';
import { sequence, type MockPolicy, type MockView } from '../runtime/mock-runner.js';
import { handler } from '../runtime/specs.js';
import type { ChatTurn } from '../state.js';
import { RULE_NUMBERS } from '../tools/allocation.js';
import { SPECIALISTS, type Lang, type SpecialistKey } from '../types.js';
import { collectNumbers, numbersInText, splitSentences } from './numbers.js';
import {
  budgetTopic, describeQuestion, normalize, purchaseOfThing, rejectionQuestion, stockCostQuestion, stockMentions, wantsStockPick, wantsTopSpending,
  type BudgetTopic,
} from './intent.js';
import { toCyrillic, toLatin } from './script.js';
import { freshContext } from './specialist.js';
import { codeTool } from './tools.js';

export type QuestionPayload = { questionId: string; question: string; lang: Lang; cyrillic?: boolean };

export { normalize };

/** Each specialist decides by itself whether a question is in its domain (no central routing switch). */
export const DOMAIN_KEYWORDS: Record<SpecialistKey, string[]> = {
  budget: ['budzet', 'potros', 'trosim', 'trosi', 'stedn', 'stedi', 'ustedi', 'ustedet', 'usted', 'plan', 'slobodn', 'racun', 'stanje', 'kirij', 'kredit', 'zabav', 'hran', 'teretan', 'prevoz', 'mesec', 'plat', 'troskov', 'rezerv',
    'budget', 'spend', 'save', 'saving', 'balance', 'rent', 'loan', 'expense', 'food', 'gym', 'free capital', 'month', 'salary'],
  opportunities: ['akcij', 'indikator', 'signal', 'zelen', 'crven', 'prilik', 'trend', 'deonic', 'stock', 'share', 'indicator', 'opportunit', 'green', 'red',
    'aapl', 'msft', 'nvda', 'googl', 'amzn', 'meta', 'tsla', 'jpm', 'jnj', 'xom', 'coca', 'apple', 'tesla', 'nvidia'],
  brokers: ['broker', 'provizij', 'naknad', 'fond', 'zastit', 'regulator', 'komisij', 'dozvol', 'licenc', 'mtrader', 'ilirika', 'kapital rs', 'xtb', 'raiffeisen', 'rajfajzen', 'commission', 'fee', 'leverage', 'poluga', 'trosak kupovine', 'licens', 'cheapest', 'najjeftin'],
  portfolio: ['portfolio', 'portfolij', 'portfelj', 'pozicij', 'dobit', 'gubit', 'profit', 'loss', 'p/l', 'moje investicije', 'my investments', 'ulozen', 'zarad', 'investicij'],
};

export function inDomain(key: SpecialistKey, question: string): boolean {
  // Questions with one clear owner: why a candidate was rejected → agent 2, who ran the negotiation (the reasons come
  // from agents 1 and 3 and are in the shared state); the cost of buying a stock → agent 3; where the money goes → agent 1.
  if (rejectionQuestion(question)) return key === 'opportunities';
  if (stockCostQuestion(question)) return key === 'brokers';
  if (wantsTopSpending(question)) return key === 'budget';
  const q = ` ${normalize(question).replace(/[^\p{L}\p{N}/ ]/gu, ' ')} `;
  if (DOMAIN_KEYWORDS[key].some((k) => (k.length <= 3 ? q.includes(` ${k.trim()} `) : q.includes(k)))) return true;
  // Beyond keywords: a named stock (or a request for a stock pick) is agent 2's; buying a thing is agent 1's.
  if (key === 'opportunities') {
    const st = stockMentions(question);
    return st.known.length > 0 || st.unknown.length > 0 || wantsStockPick(question);
  }
  if (key === 'budget') return purchaseOfThing(question) !== undefined;
  return false;
}

/** The chat turns before `questionId`, most recent last. */
export function previousTurns(ctx: KasicaContext, questionId: string, n = 3): ChatTurn[] {
  const i = ctx.state.chat.findIndex((t) => t.questionId === questionId);
  return ctx.state.chat.slice(Math.max(0, i - n), i);
}

/**
 * A follow-up ("a kod drugog?", "and last month?") names no domain; the specialists that answered the previous turn
 * take it again. Each specialist checks this for itself from the shared conversation.
 */
const FOLLOW_UP = /^(a|i|pa|and|so|what about|how about|sta je sa|sta kaze)\b|\b(drug\w*|ostal\w*|isto|prethodn\w*|prosl\w*|other|others|same|previous|last one|that one)\b/;

/** Words that point back to the conversation ("a…", "kod drugog", "what about…"). */
export function looksLikeFollowUp(question: string): boolean {
  return FOLLOW_UP.test(normalize(question).replace(/[^\p{L}\p{N} ]/gu, ' ').trim());
}

export function isFollowUpFor(ctx: KasicaContext, key: SpecialistKey, questionId: string, question: string): boolean {
  if (SPECIALISTS.some((k) => inDomain(k, question)) || !looksLikeFollowUp(question)) return false;
  const prev = previousTurns(ctx, questionId, 1)[0];
  return Boolean(prev?.claims.includes(key));
}

class QuestionInDomain extends SituationSpecification {
  constructor(
    private readonly ctx: KasicaContext,
    private readonly key: SpecialistKey,
  ) {
    super();
  }
  isSatisfiedBy({ event }: SituationContext): boolean {
    if (event.type !== EV.questionAsked) return false;
    const { questionId, question } = event.payload as QuestionPayload;
    return inDomain(this.key, question) || isFollowUpFor(this.ctx, this.key, questionId, question);
  }
}

export function turnOf(ctx: KasicaContext, questionId: string): ChatTurn | undefined {
  return ctx.state.chat.find((t) => t.questionId === questionId);
}

const stripDisclaimer = (a: string) => a.split('\n\n')[0]!.trim();

/** Recent conversation as plain text (answers without the disclaimer, in Latin script). */
export function conversationText(ctx: KasicaContext, questionId: string): string {
  const prev = previousTurns(ctx, questionId);
  if (!prev.length) return '(none)';
  return prev
    .map((t) => `Client: ${toLatin(t.question)}\nKasica: ${toLatin(stripDisclaimer(t.answer ?? '(no answer)')).slice(0, 600)}`)
    .join('\n');
}

/** Headlines of the latest report (numbers in them are verified card values). */
export function reportText(ctx: KasicaContext): string {
  const r = ctx.state.report;
  if (!r) return '(no report yet)';
  return r.cards.map((c) => `${c.title}: ${c.headline}`).join('\n');
}

/**
 * Wrap tools so every result's numbers become allowed numbers (for a report or a chat answer).
 * Numbers the model passed in as arguments (and that a tool may echo back) are NOT recorded: a model must not be
 * able to launder an invented number through a tool call.
 */
export function recording(tools: Tool[], sink: () => Set<number> | undefined): Tool[] {
  return tools.map((t) => ({
    ...t,
    invoke: async (args: any) => {
      const out = await t.invoke(args);
      const facts = sink();
      if (facts) {
        const fromModel = collectNumbers(args ?? {});
        for (const n of collectNumbers(out)) if (!fromModel.has(n)) facts.add(n);
      }
      return out;
    },
  }));
}

export const answerToolName = (key: SpecialistKey) => `answer_${key}_question`;

/**
 * Specialist chat: claim the question synchronously (so agent 5 knows whom to wait for), then answer with own tools.
 */
export function specialistChatHandler(
  ctx: KasicaContext,
  key: SpecialistKey,
  selfId: () => string,
  instruction: string,
  domainTools: () => Tool[],
): SituationHandler {
  return handler(new QuestionInDomain(ctx, key), ({ event }) => {
    const { questionId, question, lang } = event.payload as QuestionPayload;
    const turn = turnOf(ctx, questionId);
    if (!turn) return;
    turn.claims.push(key);
    publish(ctx, selfId(), EV.questionClaimed, { questionId, agent: key });
    const answer = codeTool(answerToolName(key), 'Send your answer to the main agent.', { text: { type: 'string' } }, ['text'], ({ text }) => {
      if (turn.partials.some((p) => p.agent === key)) return { ok: false, reason: 'already answered' };
      turn.partials.push({ agent: key, text: String(text ?? '') });
      publish(ctx, selfId(), EV.answerPartial, { questionId, agent: key });
      return { ok: true };
    });
    const tools = [...recording(domainTools(), () => turn.facts), answer];
    ctx.api.runLoop(
      selfId(),
      [
        `[question:${questionId}] Language: ${lang}.`,
        `Recent conversation:\n${conversationText(ctx, questionId)}`,
        `Latest report:\n${reportText(ctx)}`,
        `Question analysis: ${describeQuestion(question)}.`,
        `The client asks: "${toLatin(question)}". Use your tools, then call ${answerToolName(key)} with 4–6 sentences for the main agent:`,
        'the FIRST sentence answers exactly what was asked (e.g. rent → the rent amount; entertainment → entertainment spending);',
        'then the key numbers with a comparison (plan, previous month, other brokers or other stocks);',
        'for "should I buy X" or "what should I buy": never recommend — show what Kasica can check (signal, price, cost, budget);',
        'a stock that is not in Kasica data: say it is not in the data, never give a price; a thing to buy: compare its price with free capital (check_purchase);',
        'a broker follow-up without an amount: use the amount from the previous answer or the latest report;',
        '"why was X rejected": quote the real reasons per round from get_negotiation (who rejected, in which round, why) and the outcome;',
        '"what does buying X cost": the first sentence is the cost at the licensed broker from stock_purchase_cost, then say which amount it is for;',
        '"where does my money go": the first sentence names the largest items from get_top_spending with their amounts and shares;',
        'what it means for the client. If the question refers to the conversation ("the other broker", "and last month"), answer that.',
        'Use only numbers from your tools. No investment advice.',
      ].join('\n'),
      { model: ctx.config.models[key], context: freshContext(instruction), tools },
    );
  });
}


export function allowedForTurn(ctx: KasicaContext, turn: ChatTurn): Set<number> {
  const s = ctx.state;
  const set = collectNumbers({ b: s.budget, c: s.candidates, br: s.brokerAnalysis, cc: s.candidateCosts, p: s.portfolio, fx: s.fx, r: s.report?.cards });
  for (const n of turn.facts) set.add(n);
  // Follow-ups may repeat numbers that tools returned for the previous questions.
  for (const t of previousTurns(ctx, turn.questionId)) {
    for (const n of t.facts) set.add(n);
    for (const n of numbersInText(t.question)) set.add(n); // the client's own numbers ("za 300 USD")
  }
  for (const n of RULE_NUMBERS) set.add(n);
  for (const n of numbersInText(turn.question)) set.add(n);
  return set;
}

const MODEL_DISCLAIMER = /(ovo nije finansijski savet|this is not financial advice|kasica samo izveštava|kasica only reports)/i;

/** Drop disclaimer sentences a model wrote itself (code appends the disclaimer exactly once). */
export function stripDisclaimers(text: string): string {
  return splitSentences(text.replace(/\s*\/\s*(?=This is not financial advice)/gi, ' '))
    .filter((s) => !MODEL_DISCLAIMER.test(s))
    .join(' ');
}

/** Final chat text: Cyrillic when the client wrote in Cyrillic (names, tickers, currencies stay Latin), + sr/en disclaimer. */
export function withDisclaimer(raw: string, cyrillic = false): string {
  const text = stripDisclaimers(raw);
  return cyrillic ? `${toCyrillic(text)}\n\n${toCyrillic(DISCLAIMER.sr)} / ${DISCLAIMER.en}` : `${text}\n\n${DISCLAIMER.sr} / ${DISCLAIMER.en}`;
}


// ---------- mock policies (offline) ----------
// Scripted answers built only from tool results, in the same 4–6 sentence shape the live prompt asks for.

const q = (v: MockView) => /The client asks: "([\s\S]*?)"\. Use your tools/.exec(v.userMessage)?.[1] ?? '';
const recent = (v: MockView) => /Recent conversation:\n([\s\S]*?)\nLatest report:/.exec(v.userMessage)?.[1] ?? '';
const reportBlock = (v: MockView) => /Latest report:\n([\s\S]*?)\nQuestion analysis:/.exec(v.userMessage)?.[1] ?? '';
const n = (x: number, lang: Lang) => fmt(x, lang);
const sign = (x: number) => (x > 0 ? '+' : '');

/** Trade amount for a broker question: the question, else the previous answers, else the latest report. */
export function brokerAmountFrom(question: string, conversation: string, report: string): number | undefined {
  const own = numbersInText(question).find((x) => x >= 10);
  if (own) return own;
  const re = /(?:kupovin[ua] od|kupovina od|purchase of|for a|za)\s+([\d.,]+)\s*USD/gi;
  const last = (text: string) =>
    [...text.matchAll(re)].map((m) => numbersInText(m[1]!)[0]).filter((x): x is number => (x ?? 0) >= 10).at(-1);
  return last(conversation) ?? last(report);
}

const ACC: Record<string, { sr: string; en: string }> = {
  food: { sr: 'hranu i suplemente', en: 'food and supplements' },
  gym: { sr: 'teretanu', en: 'the gym' },
  comfort: { sr: 'komfor', en: 'comfort' },
  entertainment: { sr: 'zabavu', en: 'entertainment' },
  transport: { sr: 'prevoz', en: 'transport' },
};

function budgetAnswer(v: MockView, topic: BudgetTopic, lang: Lang): string {
  const en = lang === 'en';
  const f = v.results.get_projected_free_capital;
  const cats: any[] = v.results.get_spend_vs_plan.categories;
  const over = [...cats].sort((a, b) => b.deviationPct.value - a.deviationPct.value)[0];
  const cmp = v.results.compare_with_previous_month.comparison;
  const fixed: any[] = v.results.get_fixed_costs_status.fixedCosts;
  const cut = v.results.estimate_cut_savings;
  const label = (c: string) => CATEGORY_LABEL[c]?.[lang] ?? c;
  const s: string[] = [];
  const freeLine = en
    ? `By the end of the month you should have about ${n(f.freeCapital.value, lang)} RSD of free capital (balance ${n(f.balance.value, lang)} RSD minus unpaid fixed costs, expected spending and a one-month reserve of ${n(f.buffer.value, lang)} RSD).`
    : `Do kraja meseca trebalo bi da vam ostane oko ${n(f.freeCapital.value, lang)} RSD slobodnog kapitala (stanje ${n(f.balance.value, lang)} RSD umanjeno za neplaćene fiksne troškove, očekivanu potrošnju i rezervu od mesec dana od ${n(f.buffer.value, lang)} RSD).`;
  const varLine = en
    ? `Variable spending so far this month is ${n(cmp.currentVariableSpent.value, lang)} RSD, versus ${n(cmp.variableSpent.value, lang)} RSD in the same days of last month (${sign(cmp.changePct.value)}${n(cmp.changePct.value, lang)}%).`
    : `Promenljiva potrošnja ovog meseca je ${n(cmp.currentVariableSpent.value, lang)} RSD, a u istim danima prošlog meseca bila je ${n(cmp.variableSpent.value, lang)} RSD (${sign(cmp.changePct.value)}${n(cmp.changePct.value, lang)}%).`;

  if (topic.kind === 'top') {
    const t = v.results.get_top_spending;
    const name = (i: any) => (i.kind === 'variable' ? label(i.id) : i.name);
    const item = (i: any) => `${name(i)} ${n(i.amount.value, lang)} RSD (${n(i.sharePct.value, lang)}%)`;
    const top3 = t.items.slice(0, 3);
    const vars = t.items.filter((i: any) => i.kind === 'variable');
    const bigVar = vars[0];
    s.push(
      en
        ? `This month so far (to ${t.asOf}) most of your money went to: ${top3.map(item).join(', ')}.`
        : `Ovog meseca (do ${t.asOf}) najviše novca vam je otišlo na: ${top3.map(item).join(', ')}.`,
      en
        ? `In total ${n(t.total.value, lang)} RSD went out: fixed costs already paid plus variable spending.`
        : `Ukupno je otišlo ${n(t.total.value, lang)} RSD: već plaćeni fiksni troškovi i promenljiva potrošnja.`,
    );
    if (bigVar)
      s.push(
        en
          ? `The largest variable category is ${label(bigVar.id)}: ${n(bigVar.amount.value, lang)} RSD against a monthly plan of ${n(bigVar.plan.value, lang)} RSD; furthest over plan is ${label(over.category)} (${sign(over.deviationPct.value)}${n(over.deviationPct.value, lang)}%).`
          : `Najveća promenljiva kategorija je ${label(bigVar.id)}: ${n(bigVar.amount.value, lang)} RSD, a mesečni plan je ${n(bigVar.plan.value, lang)} RSD; najviše iznad plana je ${label(over.category)} (${sign(over.deviationPct.value)}${n(over.deviationPct.value, lang)}%).`,
      );
    if (t.unpaidFixed.length)
      s.push(
        en
          ? `Not paid yet this month: ${t.unpaidFixed.map((f: any) => `${f.name} ${n(f.amount.value, lang)} RSD`).join(', ')}.`
          : `Još neplaćeno ovog meseca: ${t.unpaidFixed.map((f: any) => `${f.name} ${n(f.amount.value, lang)} RSD`).join(', ')}.`,
      );
    s.push(en ? 'Fixed costs are planned, so the room to save is in variable spending.' : 'Fiksni troškovi su planirani, pa je prostor za uštedu u promenljivoj potrošnji.');
    return s.join(' ');
  }
  if (topic.kind === 'purchase') {
    const r = v.results.check_purchase;
    // "600 EUR (≈ 70.312 RSD by the NBS middle rate)" when the client named another currency.
    const asked = (x: any) =>
      x.asked && x.asked.currency !== 'RSD'
        ? en
          ? `${n(x.asked.amount.value, lang)} ${x.asked.currency} (${n(x.price.value, lang)} RSD at the NBS middle rate of ${n(x.asked.rate.value, lang)})`
          : `${n(x.asked.amount.value, lang)} ${x.asked.currency} (${n(x.price.value, lang)} RSD po srednjem kursu NBS od ${n(x.asked.rate.value, lang)})`
        : en
          ? `a purchase of ${n(x.price.value, lang)} RSD`
          : `kupovina od ${n(x.price.value, lang)} RSD`;
    const after = (x: any) => (x.asked && x.asked.currency !== 'RSD' ? 'posle toga' : 'posle nje');
    if (!r) {
      s.push(en ? 'Tell me the price and I will compare it with your free capital for this month.' : 'Recite mi cenu i uporediću je sa vašim slobodnim kapitalom za ovaj mesec.', freeLine);
    } else if (r.fits) {
      s.push(
        en
          ? `Yes, ${asked(r)} fits into your free capital of ${n(r.freeCapital.value, lang)} RSD at month end; ${n(r.remainingAfter.value, lang)} RSD would be left.`
          : `Da, ${asked(r)} staje u slobodan kapital do kraja meseca od ${n(r.freeCapital.value, lang)} RSD; ${after(r)} ostalo bi ${n(r.remainingAfter.value, lang)} RSD.`,
        en
          ? `It would use ${n(r.pctOfFree.value, lang)}% of the free capital; the one-month reserve of ${n(r.buffer.value, lang)} RSD stays untouched.`
          : `To je ${n(r.pctOfFree.value, lang)}% slobodnog kapitala; rezerva od mesec dana (${n(r.buffer.value, lang)} RSD) ostaje netaknuta.`,
      );
    } else {
      s.push(
        en
          ? `Not without touching the reserve: ${asked(r).replace(/^a purchase of /, '')} is ${n(r.shortfall.value, lang)} RSD more than your free capital of ${n(r.freeCapital.value, lang)} RSD at month end.`
          : `Ne bez diranja rezerve: ${asked(r).replace(/^kupovina od /, '')} je ${n(r.shortfall.value, lang)} RSD više od slobodnog kapitala do kraja meseca (${n(r.freeCapital.value, lang)} RSD).`,
        en
          ? `The free capital already keeps a one-month reserve of ${n(r.buffer.value, lang)} RSD aside.`
          : `Slobodan kapital već čuva rezervu od mesec dana (${n(r.buffer.value, lang)} RSD).`,
      );
    }
    if (r)
      s.push(
        en
          ? 'Money spent on it is not available for investing this month (Kasica plans at most 50% of free capital for that). The decision is yours; Kasica only compares the numbers.'
          : 'Novac potrošen na to ovog meseca nije dostupan za ulaganje (Kasica za to planira najviše 50% slobodnog kapitala). Odluka je vaša; Kasica samo poredi brojeve.',
      );
    return s.join(' ');
  }
  if (topic.kind === 'fixed') {
    const item = fixed.find((x) => x.id === topic.id);
    if (item) {
      s.push(
        en
          ? `${item.name} is ${n(item.amount.value, lang)} RSD a month, and this month it is ${item.paid.value ? 'already paid' : 'not paid yet'}.`
          : `${item.name}: ${n(item.amount.value, lang)} RSD mesečno, a ovog meseca je ${item.paid.value ? 'već plaćeno' : 'još neplaćeno'}.`,
        en
          ? `It is one of your ${n(fixed.length, lang)} fixed monthly costs; fixed costs are planned, so the room for saving is in variable spending, where ${label(over.category)} is furthest over plan (${sign(over.deviationPct.value)}${n(over.deviationPct.value, lang)}%).`
          : `To je jedan od ${n(fixed.length, lang)} fiksnih mesečnih troškova; oni su planirani, pa je prostor za uštedu u promenljivoj potrošnji, gde je najviše iznad plana ${label(over.category)} (${sign(over.deviationPct.value)}${n(over.deviationPct.value, lang)}%).`,
        freeLine,
      );
      return s.join(' ');
    }
  }
  if (topic.kind === 'category') {
    const c = cats.find((x) => x.category === topic.category)!;
    const acc = ACC[topic.category]![lang];
    s.push(
      en
        ? `This month you have spent ${n(c.spent.value, lang)} RSD on ${acc}, against a plan of ${n(c.plan.value, lang)} RSD (${sign(c.deviationPct.value)}${n(c.deviationPct.value, lang)}%).`
        : `Na ${acc} ste ovog meseca potrošili ${n(c.spent.value, lang)} RSD, a plan je ${n(c.plan.value, lang)} RSD (${sign(c.deviationPct.value)}${n(c.deviationPct.value, lang)}%).`,
      en
        ? `Spending evenly through the month, by today it would have been about ${n(c.proRataPlan.value, lang)} RSD.`
        : `Da trošite ravnomerno kroz mesec, do danas bi to bilo oko ${n(c.proRataPlan.value, lang)} RSD.`,
      varLine,
    );
    if (c.deviationPct.value > 0 && cut?.savings)
      s.push(
        en
          ? `Halving it for the remaining ${n(cut.daysLeft.value, lang)} days would keep about ${n(cut.savings.value, lang)} RSD.`
          : `Ako je prepolovite u preostalih ${n(cut.daysLeft.value, lang)} dana, sačuvaćete oko ${n(cut.savings.value, lang)} RSD.`,
      );
    else s.push(en ? 'This category is within plan.' : 'Ova kategorija je u planu.');
    return s.join(' ');
  }
  if (topic.kind === 'balance') {
    s.push(
      en ? `Your account balance is ${n(f.balance.value, lang)} RSD (as of ${f.balance.asOf}).` : `Na računu imate ${n(f.balance.value, lang)} RSD (stanje na dan ${f.balance.asOf}).`,
      en
        ? `Unpaid fixed costs this month are ${n(f.unpaidFixed.value, lang)} RSD and the spending expected until month end is ${n(f.remainingVariable.value, lang)} RSD.`
        : `Neplaćeni fiksni troškovi ovog meseca su ${n(f.unpaidFixed.value, lang)} RSD, a očekivana potrošnja do kraja meseca ${n(f.remainingVariable.value, lang)} RSD.`,
      freeLine,
    );
    return s.join(' ');
  }
  s.push(
    en
      ? `By the end of the month you should have about ${n(f.freeCapital.value, lang)} RSD of free capital.`
      : `Do kraja meseca trebalo bi da vam ostane oko ${n(f.freeCapital.value, lang)} RSD slobodnog kapitala.`,
    en
      ? `That is your balance of ${n(f.balance.value, lang)} RSD minus unpaid fixed costs (${n(f.unpaidFixed.value, lang)} RSD), the spending expected until month end (${n(f.remainingVariable.value, lang)} RSD) and a one-month reserve (${n(f.buffer.value, lang)} RSD).`
      : `To je stanje od ${n(f.balance.value, lang)} RSD umanjeno za neplaćene fiksne troškove (${n(f.unpaidFixed.value, lang)} RSD), očekivanu potrošnju do kraja meseca (${n(f.remainingVariable.value, lang)} RSD) i rezervu od mesec dana (${n(f.buffer.value, lang)} RSD).`,
    en
      ? `The category furthest over plan is ${label(over.category)}: ${n(over.spent.value, lang)} RSD spent against a plan of ${n(over.plan.value, lang)} RSD (${sign(over.deviationPct.value)}${n(over.deviationPct.value, lang)}%).`
      : `Najviše iznad plana je ${label(over.category)}: potrošeno ${n(over.spent.value, lang)} RSD, a plan je ${n(over.plan.value, lang)} RSD (${sign(over.deviationPct.value)}${n(over.deviationPct.value, lang)}%).`,
    varLine,
  );
  if (cut?.savings)
    s.push(
      en
        ? `Cutting ${label(over.category)} by half for the remaining ${n(cut.daysLeft.value, lang)} days would keep about ${n(cut.savings.value, lang)} RSD more.`
        : `Ako kategoriju ${label(over.category)} prepolovite u preostalih ${n(cut.daysLeft.value, lang)} dana, sačuvaćete oko ${n(cut.savings.value, lang)} RSD.`,
    );
  return s.join(' ');
}

function opportunitiesAnswer(v: MockView, lang: Lang): string {
  const en = lang === 'en';
  const question = q(v);
  const rows: any[] = v.results.scan_market.rows;
  const greens = rows.filter((r) => r.signal === 'green').sort((a, b) => b.change30dPct.value - a.change30dPct.value);
  const vb = rows[0]?.validBars ?? 0;
  const st = stockMentions(question);
  const s: string[] = [];
  const unknownLine = (names: string[]) =>
    en
      ? `${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} not among the ${n(rows.length, lang)} stocks in Kasica's data, so I have no price or signal for ${names.length > 1 ? 'them' : 'it'}.`
      : `${names.join(', ')} ${names.length > 1 ? 'nisu' : 'nije'} među ${n(rows.length, lang)} akcija u Kasica podacima, pa nemam ni cenu ni signal.`;
  const rowLine = (r: any) =>
    en
      ? `${r.symbol} is ${r.signal === 'green' ? 'green (rising)' : 'red (falling)'} on the Kasica indicator; last close ${n(r.lastClose.value, lang)} USD, 30-day change ${sign(r.change30dPct.value)}${n(r.change30dPct.value, lang)}%, daily volatility ${n(r.volatility20dPct.value, lang)}% over 20 days.`
      : `${r.symbol} je ${r.signal === 'green' ? 'zelena (raste)' : 'crvena (opada)'} na Kasica indikatoru; poslednja cena ${n(r.lastClose.value, lang)} USD, promena za 30 dana ${sign(r.change30dPct.value)}${n(r.change30dPct.value, lang)}%, dnevna volatilnost ${n(r.volatility20dPct.value, lang)}% (20 dana).`;
  const brokerLine = reportBlock(v).split('\n').find((l) => /^Broker:/.test(l));

  if (st.known.length) {
    const sym = st.known[0]!;
    const r = rows.find((x) => x.symbol === sym);
    s.push(
      en
        ? `Kasica does not tell you whether to buy ${sym} — that would be investment advice; here is what the data shows.`
        : `Kasica vam ne kaže da li da kupite ${sym} — to bi bio investicioni savet; evo šta pokazuju podaci.`,
    );
    if (r) s.push(rowLine(r));
    for (const other of st.known.slice(1, 3)) {
      const o = rows.find((x) => x.symbol === other);
      if (o) s.push(rowLine(o));
    }
    if (st.unknown.length) s.push(unknownLine(st.unknown));
    s.push(
      en
        ? `The indicator has ${n(vb, lang)} valid days out of 100 daily prices, so it is a short-term signal; Kasica can also check what a purchase would cost at a broker licensed in Serbia and whether it fits your budget.`
        : `Indikator ima ${n(vb, lang)} važećih dana od 100 dnevnih cena, pa je to kratkoročan signal; Kasica može da proveri i koliko bi kupovina koštala kod brokera sa dozvolom u Srbiji i da li staje u budžet.`,
    );
  } else if (st.unknown.length) {
    s.push(unknownLine(st.unknown));
    s.push(en ? `Kasica follows: ${rows.map((r) => r.symbol).join(', ')}.` : `Kasica prati: ${rows.map((r) => r.symbol).join(', ')}.`);
  } else if (wantsStockPick(question)) {
    s.push(
      en
        ? 'Kasica does not pick stocks for you — that would be investment advice; it shows what it can check.'
        : 'Kasica ne bira akcije umesto vas — to bi bio investicioni savet; pokazuje šta može da proveri.',
      greens.length
        ? en
          ? `${n(greens.length, lang)} of ${n(rows.length, lang)} stocks are green on the Kasica indicator now: ${greens.map((r) => r.symbol).join(', ')}.`
          : `Na Kasica indikatoru sada je zeleno ${n(greens.length, lang)} od ${n(rows.length, lang)} akcija: ${greens.map((r) => r.symbol).join(', ')}.`
        : en
          ? `None of the ${n(rows.length, lang)} stocks is green on the Kasica indicator now.`
          : `Nijedna od ${n(rows.length, lang)} akcija sada nije zelena na Kasica indikatoru.`,
      en
        ? 'For every proposal the agents check whether it fits your budget and whether the cost at a broker licensed in Serbia is at most 3%.'
        : 'Za svaki predlog agenti proveravaju da li staje u budžet i da li je trošak kod brokera sa dozvolom u Srbiji najviše 3%.',
    );
    if (brokerLine) s.push(en ? `In the latest report: ${brokerLine.replace(/^Broker:\s*/, '')}` : `U poslednjem izveštaju: ${brokerLine.replace(/^Broker:\s*/, '')}`);
  } else {
    s.push(
      greens.length
        ? en
          ? `${n(greens.length, lang)} of ${n(rows.length, lang)} stocks show green on the Kasica indicator: ${greens.map((r) => r.symbol).join(', ')}.`
          : `Na Kasica indikatoru zeleno pokazuje ${n(greens.length, lang)} od ${n(rows.length, lang)} akcija: ${greens.map((r) => r.symbol).join(', ')}.`
        : en
          ? `None of the ${n(rows.length, lang)} stocks shows green on the Kasica indicator right now.`
          : `Trenutno nijedna od ${n(rows.length, lang)} akcija nije zelena na Kasica indikatoru.`,
    );
    if (greens[0]) s.push(rowLine(greens[0]));
    s.push(
      en
        ? `Green only means the indicator line is rising; with 100 daily prices it has ${n(vb, lang)} valid days, so it is a short-term signal.`
        : `Zeleno znači samo da linija indikatora raste; sa 100 dnevnih cena ima ${n(vb, lang)} važećih dana, pa je to kratkoročan signal.`,
    );
  }
  s.push(DATA_NOT_ADVICE[lang]);
  return s.join(' ');
}

const AGENT_NAME: Record<'budget' | 'brokers', Record<Lang, string>> = {
  budget: { sr: 'agent Budžet', en: 'the Budget agent' },
  brokers: { sr: 'agent Brokeri', en: 'the Brokers agent' },
};
const lowerFirst = (x: string) => x.charAt(0).toLowerCase() + x.slice(1);
const noDot = (x: string) => x.replace(/\.\s*$/, '');

/** "Zašto je KO odbijena?" — the real reasons from the negotiation, round by round, then the outcome. */
function rejectionAnswer(v: MockView, lang: Lang): string {
  const en = lang === 'en';
  const ng = v.results.get_negotiation;
  if (!ng.steps.length) return en ? 'There is no negotiation yet — run the report first, then I can tell you why a stock was rejected.' : 'Pregovora još nema — prvo pokrenite izveštaj, pa ću vam reći zašto je neka akcija odbijena.';
  const all = ng.steps.flatMap((st: any) => st.rejections.map((r: any) => ({ ...r, round: st.round })));
  const asked: string[] = rejectionQuestion(q(v))?.symbols.length ? rejectionQuestion(q(v))!.symbols : [...new Set<string>(all.map((r: any) => r.symbol))];
  const s: string[] = [];
  for (const sym of asked.slice(0, 3)) {
    const mine = all.filter((r: any) => r.symbol === sym);
    if (mine.length) {
      for (const [i, r] of mine.entries()) {
        const head = i === 0 ? (en ? `${sym} was rejected in round ${r.round} by ${AGENT_NAME[r.by as 'budget'][lang]}` : `${sym} je odbijena u krugu ${r.round}; odbio ju je ${AGENT_NAME[r.by as 'budget'][lang]}`)
          : en ? `In round ${r.round} ${AGENT_NAME[r.by as 'budget'][lang]} also rejected it` : `U krugu ${r.round} odbio ju je i ${AGENT_NAME[r.by as 'budget'][lang]}`;
        s.push(`${head}: ${lowerFirst(noDot(r.reason))}.`);
      }
      // Rejected earlier, but a later round proposed it again and it passed.
      const later = [...ng.steps].reverse().find((st: any) => st.round > mine.at(-1).round && st.proposals.some((p: any) => p.symbol === sym));
      const p = later?.proposals.find((x: any) => x.symbol === sym);
      if (p && ng.outcome?.symbols.includes(sym))
        s.push(
          en
            ? `In round ${later.round} it was proposed again (${n(p.qty.value, lang)} shares = ${n(p.amount.value, lang)} USD) and passed both checks.`
            : `U krugu ${later.round} predložena je ponovo (${n(p.qty.value, lang)} kom. = ${n(p.amount.value, lang)} USD) i prošla je obe provere.`,
        );
      continue;
    }
    const c = ng.symbols.find((x: any) => x.symbol === sym);
    const proposed = ng.steps.some((st: any) => st.proposals.some((p: any) => p.symbol === sym));
    if (proposed) s.push(en ? `${sym} was not rejected: it passed both checks.` : `${sym} nije odbijena: prošla je obe provere.`);
    else if (c?.signal === 'red')
      s.push(en ? `${sym} was not rejected — it was never proposed, because it is red (falling) on the Kasica indicator.` : `${sym} nije odbijena — nije ni bila predložena, jer je crvena (opada) na Kasica indikatoru.`);
    else
      s.push(
        en
          ? `${sym} was not rejected — it was not proposed: round 0 proposes up to 3 green stocks with the highest 30-day change, and ${sym} was not among them.`
          : `${sym} nije odbijena — nije bila predložena: u krugu 0 predlažu se do 3 zelene akcije sa najvećom promenom za 30 dana, a ${sym} nije bila među njima.`,
      );
  }
  if (ng.outcome) s.push(en ? `Outcome of the negotiation: ${ng.outcome.explanation}` : `Ishod pregovora: ${ng.outcome.explanation}`);
  s.push(
    en
      ? 'The 50%-of-free-capital and 3% cost limits did not change; a new proposal only changes the split — round 0 divides that 50% between up to 3 positions, round 1 gives all of it to one.'
      : 'Granice od 50% slobodnog kapitala i 3% troška se nisu menjale; novi predlog menja samo podelu — krug 0 deli tih 50% na do 3 pozicije, a krug 1 ceo iznos daje jednoj.',
  );
  return s.join(' ');
}

/** "Koliko košta kupovina KO?" — the cost first, then the amount it is for. */
function stockCostAnswer(v: MockView, lang: Lang): string {
  const en = lang === 'en';
  const r = v.results.stock_purchase_cost;
  if (r.error || !r.licensed) {
    return en ? 'No broker licensed in Serbia publishes a tariff for buying shares, so I cannot compute the cost.' : 'Nijedan broker sa dozvolom u Srbiji ne objavljuje tarifu za kupovinu akcija, pa trošak ne mogu da izračunam.';
  }
  const partial = r.licensed.cost.fxFeeNotPublished ? (en ? ', commission only — the FX conversion fee is not published' : ', samo provizija — naknada za konverziju nije objavljena') : '';
  const amt = `${n(r.amount.value, lang)} USD`;
  const s: string[] = [
    en
      ? `Buying ${r.symbol} for ${amt} costs ${n(r.licensed.cost.cost.value, lang)} USD (${n(r.licensed.cost.costPct.value, lang)}%${partial}) at ${r.licensed.brokerName}, the cheapest broker licensed in Serbia.`
      : `Kupovina ${r.symbol} za ${amt} košta ${n(r.licensed.cost.cost.value, lang)} USD (${n(r.licensed.cost.costPct.value, lang)}%${partial}) kod brokera ${r.licensed.brokerName}, najjeftinijeg sa dozvolom u Srbiji.`,
  ];
  const b = r.basis;
  s.push(
    b.kind === 'proposal'
      ? en
        ? `That is the amount proposed in round ${b.round} of the negotiation: ${n(b.qty.value, lang)} shares at the last close of ${n(r.lastClose.value, lang)} USD.`
        : `To je iznos iz predloga u krugu ${b.round} pregovora: ${n(b.qty.value, lang)} kom. po poslednjoj ceni od ${n(r.lastClose.value, lang)} USD.`
      : b.kind === 'one_share'
        ? en
          ? `${r.symbol} was not proposed in the latest report, so this is for one share at the last close; at a larger amount the minimum commission weighs less.`
          : `${r.symbol} nije bila u predlogu poslednjeg izveštaja, pa je ovo za jednu akciju po poslednjoj ceni; na većem iznosu minimalna provizija manje opterećuje.`
        : en
          ? `That is the amount you named; the last close is ${n(r.lastClose.value, lang)} USD.`
          : `To je iznos koji ste naveli; poslednja cena je ${n(r.lastClose.value, lang)} USD.`,
    r.withinLimit
      ? en ? `That is within Kasica's limit of ${n(r.limitPct.value, lang)}%.` : `To je u granici od ${n(r.limitPct.value, lang)}% koju Kasica koristi.`
      : en ? `That is above Kasica's limit of ${n(r.limitPct.value, lang)}%, so the Brokers agent would reject it.` : `To je iznad granice od ${n(r.limitPct.value, lang)}% koju Kasica koristi, pa bi je agent Brokeri odbio.`,
  );
  if (r.unlicensedReference)
    s.push(
      en
        ? `${r.unlicensedReference.brokerName} would cost ${n(r.unlicensedReference.cost.cost.value, lang)} USD, but it is not licensed in Serbia, so it is shown for comparison only.`
        : `${r.unlicensedReference.brokerName} bi koštao ${n(r.unlicensedReference.cost.cost.value, lang)} USD, ali nema dozvolu u Srbiji, pa je samo za poređenje.`,
    );
  return s.join(' ');
}

function brokersAnswer(v: MockView, lang: Lang, amount: number | undefined): string {
  const en = lang === 'en';
  const brokers: any[] = v.results.list_brokers.brokers;
  const question = q(v);
  const ilirika = brokers.find((b) => b.feeStatus === 'max_only');
  const kapital = brokers.find((b) => b.feeStatus === 'not_offered');
  const others = (): string[] => {
    const out: string[] = [];
    if (ilirika?.maxCommission)
      out.push(
        en
          ? `${ilirika.name} publishes only maximum fees (up to ${n(ilirika.maxCommission.percent.value, lang)}%), so its cost is not computed.`
          : `${ilirika.name} objavljuje samo maksimalne naknade (do ${n(ilirika.maxCommission.percent.value, lang)}%), pa se njen trošak ne računa.`,
      );
    if (kapital) out.push(en ? `${kapital.name} does not offer share buying.` : `${kapital.name} ne nudi kupovinu akcija.`);
    return out;
  };
  if (amount === undefined || !v.results.trade_cost) {
    const licensed = brokers.filter((b) => b.licensedInSerbia.value && b.feeStatus === 'published');
    const rules = licensed.map((b) =>
      en
        ? `${b.name}: ${n(b.commissionPercent.value, lang)}% commission, minimum ${n(b.commissionMinimum.value, lang)} ${b.commissionMinimum.currency}`
        : `${b.name}: provizija ${n(b.commissionPercent.value, lang)}%, najmanje ${n(b.commissionMinimum.value, lang)} ${b.commissionMinimum.currency}`,
    );
    return [
      en ? 'Tell me the amount (e.g. "for 300 USD") and I will compute the cost at each broker.' : 'Recite iznos (npr. „za 300 USD”) i izračunaću trošak kod svakog brokera.',
      en ? `Brokers licensed in Serbia with a published tariff: ${rules.join('; ')}.` : `Brokeri sa dozvolom u Srbiji i objavljenom tarifom: ${rules.join('; ')}.`,
      ...others(),
    ].join(' ');
  }
  const costs: any[] = [...v.results.trade_cost.costs].sort((a, b) => a.cost.cost.value - b.cost.cost.value);
  const licensed = costs.find((c) => c.licensedInSerbia);
  const unlicensed = costs.find((c) => !c.licensedInSerbia);
  const partial = (c: any) => (c.cost.fxFeeNotPublished ? (en ? ', commission only — FX conversion not published' : ', samo provizija — konverzija nije objavljena') : '');
  const cost = (c: any) => `${n(c.cost.cost.value, lang)} USD (${n(c.cost.costPct.value, lang)}%${partial(c)})`;
  const licLine = licensed
    ? en
      ? `For a ${n(amount, lang)} USD purchase the cheapest broker licensed in Serbia is ${licensed.brokerName}: ${cost(licensed)}.`
      : `Za kupovinu od ${n(amount, lang)} USD najjeftiniji broker sa dozvolom u Srbiji je ${licensed.brokerName}: ${cost(licensed)}.`
    : en
      ? 'No broker licensed in Serbia publishes a tariff for buying shares.'
      : 'Nijedan broker sa dozvolom u Srbiji ne objavljuje tarifu za kupovinu akcija.';
  const xtbLine = unlicensed
    ? en
      ? `${unlicensed.brokerName} would cost ${cost(unlicensed)}, but it is not licensed in Serbia, so Kasica shows it for comparison only.`
      : `${unlicensed.brokerName} bi koštao ${cost(unlicensed)}, ali nema dozvolu u Srbiji, pa ga Kasica prikazuje samo za poređenje.`
    : '';
  const meaning =
    licensed && licensed.cost.costPct.value > 3
      ? en
        ? 'At this amount the minimum commission makes the purchase cost more than 3%, which is above Kasica’s limit.'
        : 'Na ovom iznosu minimalna provizija diže trošak iznad 3%, što je preko granice koju Kasica koristi.'
      : en
        ? 'At this amount the cost at the licensed broker is within Kasica’s 3% limit.'
        : 'Na ovom iznosu trošak kod licenciranog brokera je u granici od 3% koju Kasica koristi.';
  // "A kod drugog brokera?" → start with the other brokers for the same amount.
  const asksOther = / (drug|ostal|other)/.test(` ${normalize(question)}`);
  const first = asksOther
    ? [
        en ? `At the other brokers, for the same ${n(amount, lang)} USD purchase:` : `Kod drugih brokera, za istu kupovinu od ${n(amount, lang)} USD:`,
        xtbLine,
        ...others(),
        licLine,
      ]
    : [licLine, xtbLine, ...others()];
  return [...first, meaning].filter(Boolean).join(' ');
}

export const chatMockPolicies: Record<string, MockPolicy> = {
  [answerToolName('budget')]: sequence([
    { call: 'get_projected_free_capital' },
    { call: 'get_spend_vs_plan' },
    { call: 'compare_with_previous_month' },
    { call: 'get_fixed_costs_status' },
    (v) => {
      const topic = budgetTopic(q(v));
      if (topic.kind === 'top') return { call: 'get_top_spending' };
      if (topic.kind === 'purchase' && topic.amount) return { call: 'check_purchase', args: { price: topic.amount, currency: topic.currency } };
      const cats: any[] = v.results.get_spend_vs_plan.categories;
      const cat = topic.kind === 'category' ? topic.category : [...cats].sort((a, b) => b.deviationPct.value - a.deviationPct.value)[0].category;
      return { call: 'estimate_cut_savings', args: { category: cat, cutPct: 50 } };
    },
    (v) => ({ call: answerToolName('budget'), args: { text: budgetAnswer(v, budgetTopic(q(v)), langOf(v.userMessage)) } }),
  ]),
  [answerToolName('opportunities')]: (view) =>
    rejectionQuestion(q(view))
      ? sequence([{ call: 'get_negotiation' }, (v) => ({ call: answerToolName('opportunities'), args: { text: rejectionAnswer(v, langOf(v.userMessage)) } })])(view)
      : sequence([{ call: 'scan_market' }, (v) => ({ call: answerToolName('opportunities'), args: { text: opportunitiesAnswer(v, langOf(v.userMessage)) } })])(view),
  [answerToolName('brokers')]: (view) => {
    const cq = stockCostQuestion(q(view));
    return cq
      ? sequence([
          { call: 'stock_purchase_cost', args: { symbol: cq.symbol, ...(cq.amount ? { amount: cq.amount } : {}) } },
          (v) => ({ call: answerToolName('brokers'), args: { text: stockCostAnswer(v, langOf(v.userMessage)) } }),
        ])(view)
      : brokersPolicy(view);
  },
  answer_client: sequence([
    { call: 'get_specialist_answers' },
    (v) => ({ call: 'answer_client', args: { text: composeMockAnswer(langOf(v.userMessage), v.results.get_specialist_answers) } }),
  ]),
};

const brokersPolicy: MockPolicy = sequence([
    { call: 'list_brokers' },
    (v) => {
      const amount = brokerAmountFrom(q(v), recent(v), reportBlock(v));
      return amount ? { call: 'trade_cost', args: { amount, currency: 'USD' } } : { call: answerToolName('brokers'), args: { text: brokersAnswer(v, langOf(v.userMessage), undefined) } };
    },
    (v) => ({ call: answerToolName('brokers'), args: { text: brokersAnswer(v, langOf(v.userMessage), brokerAmountFrom(q(v), recent(v), reportBlock(v))) } }),
  ]);

chatMockPolicies[answerToolName('portfolio')] = sequence([
    { call: 'get_portfolio_pl' },
    (v) => {
      const lang = langOf(v.userMessage);
      const r = v.results.get_portfolio_pl;
      const cur = r.currency;
      const sorted = [...r.positions].sort((a: any, b: any) => b.plPct.value - a.plPct.value);
      const best = sorted[0];
      const worst = sorted.at(-1);
      const up = r.totalPl.value >= 0;
      const asOf = best?.lastClose.asOf ?? '';
      const text =
        lang === 'en'
          ? [
              `Your portfolio is ${up ? 'up' : 'down'} ${n(Math.abs(r.totalPl.value), lang)} ${cur} (${sign(r.totalPlPct.value)}${n(r.totalPlPct.value, lang)}%).`,
              `It is worth ${n(r.totalValue.value, lang)} ${cur}; you invested ${n(r.totalCost.value, lang)} ${cur}.`,
              best ? `The strongest position is ${best.symbol} (${sign(best.plPct.value)}${n(best.plPct.value, lang)}%, ${n(best.pl.value, lang)} ${cur}).` : '',
              worst && worst !== best ? `The weakest is ${worst.symbol} (${sign(worst.plPct.value)}${n(worst.plPct.value, lang)}%, ${n(worst.pl.value, lang)} ${cur}).` : '',
              `Prices are the last closes from the market snapshot (${asOf}); the result changes with every new price and is not realised until you sell.`,
            ].filter(Boolean).join(' ')
          : [
              `Sa portfolijom ste u ${up ? 'plusu' : 'minusu'} ${n(Math.abs(r.totalPl.value), lang)} ${cur} (${sign(r.totalPlPct.value)}${n(r.totalPlPct.value, lang)}%).`,
              `Portfolio vredi ${n(r.totalValue.value, lang)} ${cur}, a uloženo je ${n(r.totalCost.value, lang)} ${cur}.`,
              best ? `Najbolje stoji ${best.symbol} (${sign(best.plPct.value)}${n(best.plPct.value, lang)}%, ${n(best.pl.value, lang)} ${cur}).` : '',
              worst && worst !== best ? `Najslabije stoji ${worst.symbol} (${sign(worst.plPct.value)}${n(worst.plPct.value, lang)}%, ${n(worst.pl.value, lang)} ${cur}).` : '',
              `Cene su poslednja zatvaranja iz tržišnog snimka (${asOf}); rezultat se menja sa svakom novom cenom i nije ostvaren dok ne prodate.`,
            ].filter(Boolean).join(' ');
      return { call: answerToolName('portfolio'), args: { text } };
    },
  ]);


/** One suggested next question per domain, so the client knows what else to ask. */
export const NEXT_QUESTION: Record<SpecialistKey, Record<Lang, string>> = {
  budget: { sr: 'Možete pitati i: „Koliko kod drugog brokera košta kupovina?”', en: 'You could also ask: “How much does a purchase cost at the other brokers?”' },
  opportunities: { sr: 'Možete pitati i: „Koliko bi koštala kupovina kod brokera?”', en: 'You could also ask: “What would buying it cost at a broker?”' },
  brokers: { sr: 'Možete pitati i: „Koliko mi ostaje do kraja meseca?”', en: 'You could also ask: “How much do I have left this month?”' },
  portfolio: { sr: 'Možete pitati i: „Koje akcije su sada zelene na indikatoru?”', en: 'You could also ask: “Which stocks are green on the indicator now?”' },
};

export function unknownQuestionAnswer(lang: Lang): string {
  return lang === 'en'
    ? [
        'I am not sure what this question is about, so here is what I can help with.',
        'Budget: how much free capital you will have at month end and where you are over plan.',
        'Opportunities: which US stocks show green on the Kasica indicator.',
        'Brokers: what a purchase costs at each broker and which ones are licensed in Serbia.',
        'Portfolio: how your positions are doing.',
        'For example: “How much can I save by the end of the month?”, “Which stocks are green?”, “Which broker is cheapest?” or “How is my portfolio doing?”',
      ].join(' ')
    : [
        'Nisam siguran na šta se pitanje odnosi, pa evo u čemu mogu da pomognem.',
        'Budžet: koliko slobodnog kapitala ostaje do kraja meseca i gde ste iznad plana.',
        'Prilike: koje američke akcije su zelene na Kasica indikatoru.',
        'Brokeri: koliko košta kupovina kod svakog brokera i koji imaju dozvolu u Srbiji.',
        'Portfolio: kako stoje vaše pozicije.',
        'Na primer: „Koliko mogu da uštedim do kraja meseca?”, „Koje akcije su zelene?”, „Koji broker je najjeftiniji?” ili „Kako stoji moj portfolio?”',
      ].join(' ');
}

function composeMockAnswer(lang: Lang, r: { answers: { agent: string; text: string }[] }): string {
  if (!r.answers.length) return unknownQuestionAnswer(lang);
  const agents = r.answers.map((a) => a.agent as SpecialistKey);
  const next = NEXT_QUESTION[agents[0]!]?.[lang] ?? '';
  // At most 10 sentences in total: when several agents answered, keep the first sentences of each.
  const per = Math.max(2, Math.floor(9 / r.answers.length));
  return [...r.answers.map((a) => splitSentences(a.text).slice(0, per).join(' ')), next].filter(Boolean).join(' ');
}
