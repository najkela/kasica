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
import { toCyrillic, toLatin } from './script.js';
import { freshContext } from './specialist.js';
import { codeTool } from './tools.js';

export type QuestionPayload = { questionId: string; question: string; lang: Lang; cyrillic?: boolean };

/** Lower-case Latin without diacritics; Cyrillic is transliterated first (љ→lj, њ→nj, џ→dž, ђ→dj, ћ→c, ч→c, ш→s, ж→z). */
export function normalize(text: string): string {
  return toLatin(text).toLowerCase().replace(/đ/g, 'dj').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Each specialist decides by itself whether a question is in its domain (no central routing switch). */
export const DOMAIN_KEYWORDS: Record<SpecialistKey, string[]> = {
  budget: ['budzet', 'potros', 'trosim', 'trosi', 'stedn', 'stedi', 'ustedi', 'ustedet', 'usted', 'plan', 'slobodn', 'racun', 'stanje', 'kirij', 'kredit', 'zabav', 'hran', 'teretan', 'prevoz', 'mesec', 'plat', 'troskov', 'rezerv',
    'budget', 'spend', 'save', 'saving', 'balance', 'rent', 'loan', 'expense', 'food', 'gym', 'free capital', 'month', 'salary'],
  opportunities: ['akcij', 'indikator', 'signal', 'zelen', 'crven', 'prilik', 'trend', 'deonic', 'stock', 'share', 'indicator', 'opportunit', 'green', 'red',
    'aapl', 'msft', 'nvda', 'googl', 'amzn', 'meta', 'tsla', 'jpm', 'jnj', 'xom', 'coca', 'apple', 'tesla', 'nvidia'],
  brokers: ['broker', 'provizij', 'naknad', 'fond', 'zastit', 'regulator', 'komisij', 'dozvol', 'licenc', 'mtrader', 'ilirika', 'kapital rs', 'xtb', 'raiffeisen', 'rajfajzen', 'commission', 'fee', 'leverage', 'poluga', 'trosak kupovine', 'licens', 'cheapest', 'najjeftin'],
  portfolio: ['portfolio', 'portfelj', 'pozicij', 'dobit', 'gubit', 'profit', 'loss', 'p/l', 'moje investicije', 'my investments', 'ulozen', 'zarad', 'investicij'],
};

export function inDomain(key: SpecialistKey, question: string): boolean {
  const q = ` ${normalize(question).replace(/[^\p{L}\p{N}/ ]/gu, ' ')} `;
  return DOMAIN_KEYWORDS[key].some((k) => (k.length <= 3 ? q.includes(` ${k.trim()} `) : q.includes(k)));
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
        `The client asks: "${toLatin(question)}". Use your tools, then call ${answerToolName(key)} with 4–6 sentences for the main agent:`,
        'the direct answer; the key numbers with a comparison (plan, previous month, other brokers or other stocks);',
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
const n = (x: number, lang: Lang) => fmt(x, lang);

/** Trade amount for a broker question: from the question, else from the conversation, else 500 USD. */
function brokerAmount(v: MockView): number {
  const own = numbersInText(q(v)).find((x) => x >= 10);
  if (own) return own;
  const prev = [...recent(v).matchAll(/(?:od|of|for a|for)\s+([\d.,]+)\s*USD/gi)].map((m) => numbersInText(m[1]!)[0]).filter((x): x is number => (x ?? 0) >= 10);
  return prev.at(-1) ?? 500;
}

export const chatMockPolicies: Record<string, MockPolicy> = {
  [answerToolName('budget')]: sequence([
    { call: 'get_projected_free_capital' },
    { call: 'get_spend_vs_plan' },
    { call: 'compare_with_previous_month' },
    (v) => {
      const over = [...v.results.get_spend_vs_plan.categories].sort((a: any, b: any) => b.deviationPct.value - a.deviationPct.value)[0];
      return { call: 'estimate_cut_savings', args: { category: over.category, cutPct: 50 } };
    },
    (v) => {
      const lang = langOf(v.userMessage);
      const f = v.results.get_projected_free_capital;
      const over = [...v.results.get_spend_vs_plan.categories].sort((a: any, b: any) => b.deviationPct.value - a.deviationPct.value)[0];
      const name = CATEGORY_LABEL[over.category]?.[lang] ?? over.category;
      const cmp = v.results.compare_with_previous_month.comparison;
      const cut = v.results.estimate_cut_savings;
      const up = cmp.changePct.value >= 0;
      const text =
        lang === 'en'
          ? [
              `By the end of the month you should have about ${n(f.freeCapital.value, lang)} RSD of free capital.`,
              `That is your balance of ${n(f.balance.value, lang)} RSD minus unpaid fixed costs (${n(f.unpaidFixed.value, lang)} RSD), the spending expected until month end (${n(f.remainingVariable.value, lang)} RSD) and a one-month reserve (${n(f.buffer.value, lang)} RSD).`,
              `The category furthest over plan is ${name}: ${n(over.spent.value, lang)} RSD spent against a plan of ${n(over.plan.value, lang)} RSD (${over.deviationPct.value > 0 ? '+' : ''}${n(over.deviationPct.value, lang)}%).`,
              `Variable spending so far this month is ${n(cmp.currentVariableSpent.value, lang)} RSD, versus ${n(cmp.variableSpent.value, lang)} RSD in the same days of last month (${up ? '+' : ''}${n(cmp.changePct.value, lang)}%).`,
              `Cutting ${name} by half for the remaining ${n(cut.daysLeft.value, lang)} days would keep about ${n(cut.savings.value, lang)} RSD more.`,
            ].join(' ')
          : [
              `Do kraja meseca trebalo bi da vam ostane oko ${n(f.freeCapital.value, lang)} RSD slobodnog kapitala.`,
              `To je stanje od ${n(f.balance.value, lang)} RSD umanjeno za neplaćene fiksne troškove (${n(f.unpaidFixed.value, lang)} RSD), očekivanu potrošnju do kraja meseca (${n(f.remainingVariable.value, lang)} RSD) i rezervu od mesec dana (${n(f.buffer.value, lang)} RSD).`,
              `Najviše iznad plana je ${name}: potrošeno ${n(over.spent.value, lang)} RSD, a plan je ${n(over.plan.value, lang)} RSD (${over.deviationPct.value > 0 ? '+' : ''}${n(over.deviationPct.value, lang)}%).`,
              `Promenljiva potrošnja ovog meseca je ${n(cmp.currentVariableSpent.value, lang)} RSD, a u istim danima prošlog meseca bila je ${n(cmp.variableSpent.value, lang)} RSD (${up ? '+' : ''}${n(cmp.changePct.value, lang)}%).`,
              `Ako kategoriju ${name} prepolovite u preostalih ${n(cut.daysLeft.value, lang)} dana, sačuvaćete oko ${n(cut.savings.value, lang)} RSD.`,
            ].join(' ');
      return { call: answerToolName('budget'), args: { text } };
    },
  ]),
  [answerToolName('opportunities')]: sequence([
    { call: 'scan_market' },
    (v) => {
      const lang = langOf(v.userMessage);
      const rows: any[] = v.results.scan_market.rows;
      const greens = rows.filter((r) => r.signal === 'green').sort((a, b) => b.change30dPct.value - a.change30dPct.value);
      const top = greens[0];
      const calm = [...greens].sort((a, b) => a.volatility20dPct.value - b.volatility20dPct.value)[0];
      const vb = rows[0]?.validBars ?? 0;
      const sign = (x: number) => (x > 0 ? '+' : '');
      const text =
        lang === 'en'
          ? [
              greens.length
                ? `${greens.length} of ${rows.length} stocks show green on the Kasica indicator: ${greens.map((r) => r.symbol).join(', ')}.`
                : `None of the ${rows.length} stocks shows green on the Kasica indicator right now.`,
              top ? `Among them ${top.symbol} rose the most in 30 days (${sign(top.change30dPct.value)}${n(top.change30dPct.value, lang)}%, last close ${n(top.lastClose.value, lang)} USD).` : '',
              calm && calm !== top ? `The calmest green one is ${calm.symbol}, with a daily volatility of ${n(calm.volatility20dPct.value, lang)}% over 20 days.` : '',
              `Green only means the indicator line is rising; with 100 daily prices it has ${n(vb, lang)} valid days, so it is a short-term signal.`,
              DATA_NOT_ADVICE.en,
            ].filter(Boolean).join(' ')
          : [
              greens.length
                ? `Na Kasica indikatoru zeleno pokazuje ${greens.length} od ${rows.length} akcija: ${greens.map((r) => r.symbol).join(', ')}.`
                : `Trenutno nijedna od ${rows.length} akcija nije zelena na Kasica indikatoru.`,
              top ? `Među njima je za 30 dana najviše porasla ${top.symbol} (${sign(top.change30dPct.value)}${n(top.change30dPct.value, lang)}%, poslednja cena ${n(top.lastClose.value, lang)} USD).` : '',
              calm && calm !== top ? `Najmirnija zelena je ${calm.symbol}, sa dnevnom volatilnošću od ${n(calm.volatility20dPct.value, lang)}% u poslednjih 20 dana.` : '',
              `Zeleno znači samo da linija indikatora raste; sa 100 dnevnih cena ima ${n(vb, lang)} važećih dana, pa je to kratkoročan signal.`,
              DATA_NOT_ADVICE.sr,
            ].filter(Boolean).join(' ');
      return { call: answerToolName('opportunities'), args: { text } };
    },
  ]),
  [answerToolName('brokers')]: sequence([
    { call: 'list_brokers' },
    (v) => ({ call: 'trade_cost', args: { amount: brokerAmount(v), currency: 'USD' } }),
    (v) => {
      const lang = langOf(v.userMessage);
      const en = lang === 'en';
      const brokers: any[] = v.results.list_brokers.brokers;
      const costs = [...v.results.trade_cost.costs].sort((a: any, b: any) => a.cost.cost.value - b.cost.cost.value);
      const best = costs[0];
      const licensed = costs.find((c: any) => c.licensedInSerbia);
      const amt = best?.cost.tradeAmount.value ?? brokerAmount(v);
      const partial = (c: any) => (c.cost.fxFeeNotPublished ? (en ? ', commission only — FX conversion not published' : ', samo provizija — konverzija nije objavljena') : '');
      const ilirika = brokers.find((b) => b.feeStatus === 'max_only');
      const kapital = brokers.find((b) => b.feeStatus === 'not_offered');
      const parts: string[] = [];
      if (best) {
        parts.push(
          en
            ? `For a ${n(amt, lang)} USD purchase the cheapest is ${best.brokerName}: ${n(best.cost.cost.value, lang)} USD (${n(best.cost.costPct.value, lang)}%${partial(best)}).`
            : `Za kupovinu od ${n(amt, lang)} USD najjeftiniji je ${best.brokerName}: ${n(best.cost.cost.value, lang)} USD (${n(best.cost.costPct.value, lang)}%${partial(best)}).`,
        );
        if (!best.licensedInSerbia)
          parts.push(en ? `${best.brokerName} is not licensed in Serbia and is not in the Serbian investor protection fund.` : `${best.brokerName} nema dozvolu u Srbiji i nije u srpskom Fondu za zaštitu investitora.`);
      }
      if (licensed && licensed !== best)
        parts.push(
          en
            ? `The cheapest licensed broker with a published tariff is ${licensed.brokerName}: ${n(licensed.cost.cost.value, lang)} USD (${n(licensed.cost.costPct.value, lang)}%${partial(licensed)}).`
            : `Najjeftiniji licencirani broker sa objavljenom tarifom je ${licensed.brokerName}: ${n(licensed.cost.cost.value, lang)} USD (${n(licensed.cost.costPct.value, lang)}%${partial(licensed)}).`,
        );
      if (ilirika?.maxCommission)
        parts.push(
          en
            ? `${ilirika.name} publishes only maximum fees (up to ${n(ilirika.maxCommission.percent.value, lang)}%), so I do not compute its cost.`
            : `${ilirika.name} objavljuje samo maksimalne naknade (do ${n(ilirika.maxCommission.percent.value, lang)}%), pa njen trošak ne računam.`,
        );
      if (kapital) parts.push(en ? `${kapital.name} does not offer share buying.` : `${kapital.name} ne nudi kupovinu akcija.`);
      if (licensed && best && licensed !== best)
        parts.push(
          en
            ? 'For you this means: the lower cost comes without Serbian supervision, while at a licensed broker the minimum commission makes small purchases relatively expensive.'
            : 'Za vas to znači: niži trošak dolazi bez srpskog nadzora, a kod licenciranog brokera minimalna provizija čini male kupovine relativno skupim.',
        );
      return { call: answerToolName('brokers'), args: { text: parts.join(' ') } };
    },
  ]),
  [answerToolName('portfolio')]: sequence([
    { call: 'get_portfolio_pl' },
    (v) => {
      const lang = langOf(v.userMessage);
      const r = v.results.get_portfolio_pl;
      const cur = r.currency;
      const sorted = [...r.positions].sort((a: any, b: any) => b.plPct.value - a.plPct.value);
      const best = sorted[0];
      const worst = sorted.at(-1);
      const up = r.totalPl.value >= 0;
      const sign = (x: number) => (x > 0 ? '+' : '');
      const asOf = best?.lastClose.asOf ?? '';
      const text =
        lang === 'en'
          ? [
              `Your portfolio is worth ${n(r.totalValue.value, lang)} ${cur}; you invested ${n(r.totalCost.value, lang)} ${cur}.`,
              `That is ${up ? 'a gain' : 'a loss'} of ${n(Math.abs(r.totalPl.value), lang)} ${cur} (${sign(r.totalPlPct.value)}${n(r.totalPlPct.value, lang)}%).`,
              best ? `The strongest position is ${best.symbol} (${sign(best.plPct.value)}${n(best.plPct.value, lang)}%, ${n(best.pl.value, lang)} ${cur}).` : '',
              worst && worst !== best ? `The weakest is ${worst.symbol} (${sign(worst.plPct.value)}${n(worst.plPct.value, lang)}%, ${n(worst.pl.value, lang)} ${cur}).` : '',
              `Prices are the last closes from the market snapshot (${asOf}); the result changes with every new price and is not realised until you sell.`,
            ].filter(Boolean).join(' ')
          : [
              `Vaš portfolio vredi ${n(r.totalValue.value, lang)} ${cur}, a uloženo je ${n(r.totalCost.value, lang)} ${cur}.`,
              `To je ${up ? 'dobit' : 'gubitak'} od ${n(Math.abs(r.totalPl.value), lang)} ${cur} (${sign(r.totalPlPct.value)}${n(r.totalPlPct.value, lang)}%).`,
              best ? `Najbolje stoji ${best.symbol} (${sign(best.plPct.value)}${n(best.plPct.value, lang)}%, ${n(best.pl.value, lang)} ${cur}).` : '',
              worst && worst !== best ? `Najslabije stoji ${worst.symbol} (${sign(worst.plPct.value)}${n(worst.plPct.value, lang)}%, ${n(worst.pl.value, lang)} ${cur}).` : '',
              `Cene su poslednja zatvaranja iz tržišnog snimka (${asOf}); rezultat se menja sa svakom novom cenom i nije ostvaren dok ne prodate.`,
            ].filter(Boolean).join(' ');
      return { call: answerToolName('portfolio'), args: { text } };
    },
  ]),
  answer_client: sequence([
    { call: 'get_specialist_answers' },
    (v) => ({ call: 'answer_client', args: { text: composeMockAnswer(langOf(v.userMessage), v.results.get_specialist_answers) } }),
  ]),
};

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
