import { SituationSpecification, type SituationContext, type SituationHandler, type Tool } from '@mozaik-ai/core';
import { DATA_NOT_ADVICE, DISCLAIMER_BOTH } from '../disclaimer.js';
import { CATEGORY_LABEL, fmt, langOf } from '../format.js';
import { publish, type KasicaContext } from '../runtime/context.js';
import { EV } from '../runtime/events.js';
import { sequence, type MockPolicy, type MockView } from '../runtime/mock-runner.js';
import { handler } from '../runtime/specs.js';
import type { ChatTurn } from '../state.js';
import type { Lang, SpecialistKey } from '../types.js';
import { collectNumbers, numbersInText } from './numbers.js';
import { freshContext } from './specialist.js';
import { codeTool } from './tools.js';
import { RULE_NUMBERS } from '../tools/allocation.js';

export type QuestionPayload = { questionId: string; question: string; lang: Lang };

export function normalize(text: string): string {
  return text.toLowerCase().replace(/đ/g, 'dj').normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** Each specialist decides by itself whether a question is in its domain (no central routing switch). */
export const DOMAIN_KEYWORDS: Record<SpecialistKey, string[]> = {
  budget: ['budzet', 'potros', 'stedn', 'ustedi', 'ustedet', 'usted', 'plan', 'slobodn', 'racun', 'stanje', 'kirij', 'kredit', 'zabav', 'hran', 'teretan', 'prevoz', 'mesec',
    'budget', 'spend', 'save', 'saving', 'balance', 'rent', 'loan', 'expense', 'food', 'gym', 'free capital', 'month'],
  opportunities: ['akcij', 'indikator', 'signal', 'zelen', 'crven', 'prilik', 'trend', 'stock', 'share', 'indicator', 'opportunit', 'green', 'red',
    'aapl', 'msft', 'nvda', 'googl', 'amzn', 'meta', 'tsla', 'jpm', 'jnj', 'xom', 'coca'],
  brokers: ['broker', 'provizij', 'naknad', 'fond', 'zastit', 'regulator', 'komisij', 'mtrader', 'ilirika', 'kapital rs', 'xtb', 'raiffeisen', 'commission', 'fee', 'leverage', 'poluga', 'trosak kupovine'],
  portfolio: ['portfolio', 'portfelj', 'pozicij', 'dobit', 'gubit', 'profit', 'loss', 'p/l', 'moje investicije', 'my investments', 'ulozen', 'zarad'],
};

export function inDomain(key: SpecialistKey, question: string): boolean {
  const q = ` ${normalize(question).replace(/[^\p{L}\p{N}/ ]/gu, ' ')} `;
  return DOMAIN_KEYWORDS[key].some((k) => (k.length <= 3 ? q.includes(` ${k.trim()} `) : q.includes(k)));
}

class QuestionInDomain extends SituationSpecification {
  constructor(private readonly key: SpecialistKey) {
    super();
  }
  isSatisfiedBy({ event }: SituationContext): boolean {
    return event.type === EV.questionAsked && inDomain(this.key, (event.payload as QuestionPayload).question);
  }
}

export function turnOf(ctx: KasicaContext, questionId: string): ChatTurn | undefined {
  return ctx.state.chat.find((t) => t.questionId === questionId);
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
  return handler(new QuestionInDomain(key), ({ event }) => {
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
      `[question:${questionId}] Language: ${lang}. The client asks: "${question}". Answer briefly from your tools, then call ${answerToolName(key)}.`,
      { model: ctx.config.models[key], context: freshContext(instruction), tools },
    );
  });
}


export function allowedForTurn(ctx: KasicaContext, turn: ChatTurn): Set<number> {
  const s = ctx.state;
  const set = collectNumbers({ b: s.budget, c: s.candidates, br: s.brokerAnalysis, cc: s.candidateCosts, p: s.portfolio, fx: s.fx, r: s.report?.cards });
  for (const n of turn.facts) set.add(n);
  for (const n of RULE_NUMBERS) set.add(n);
  for (const n of numbersInText(turn.question)) set.add(n);
  return set;
}

export function withDisclaimer(text: string): string {
  return `${text}\n\n${DISCLAIMER_BOTH}`;
}

// ---------- mock policies (offline) ----------

const q = (v: MockView) => /The client asks: "([\s\S]*)"\. Answer/.exec(v.userMessage)?.[1] ?? '';

export const chatMockPolicies: Record<string, MockPolicy> = {
  [answerToolName('budget')]: sequence([
    { call: 'get_projected_free_capital' },
    { call: 'get_spend_vs_plan' },
    (v) => {
      const lang = langOf(v.userMessage);
      const free = v.results.get_projected_free_capital.freeCapital.value;
      const over = [...v.results.get_spend_vs_plan.categories].sort((a: any, b: any) => b.deviationPct.value - a.deviationPct.value)[0];
      const name = CATEGORY_LABEL[over.category]?.[lang] ?? over.category;
      const text =
        lang === 'en'
          ? `Projected free capital at month end is ${fmt(free, 'en')} RSD. The category furthest over plan is ${name} (${fmt(over.deviationPct.value, 'en')}%).`
          : `Projektovani slobodan kapital do kraja meseca je ${fmt(free, 'sr')} RSD. Najviše iznad plana je ${name} (${fmt(over.deviationPct.value, 'sr')}%).`;
      return { call: answerToolName('budget'), args: { text } };
    },
  ]),
  [answerToolName('opportunities')]: sequence([
    { call: 'scan_market' },
    (v) => {
      const lang = langOf(v.userMessage);
      const greens = v.results.scan_market.rows.filter((r: any) => r.signal === 'green').map((r: any) => r.symbol);
      const text =
        lang === 'en'
          ? `Green on the Kasica indicator: ${greens.join(', ') || 'none'}. ${DATA_NOT_ADVICE.en}`
          : `Zelene na Kasica indikatoru: ${greens.join(', ') || 'nijedna'}. ${DATA_NOT_ADVICE.sr}`;
      return { call: answerToolName('opportunities'), args: { text } };
    },
  ]),
  [answerToolName('brokers')]: sequence([
    (v) => {
      const amount = numbersInText(q(v)).find((n) => n >= 10) ?? 500;
      return { call: 'trade_cost', args: { amount, currency: 'USD' } };
    },
    (v) => {
      const lang = langOf(v.userMessage);
      const costs = [...v.results.trade_cost.costs].sort((a: any, b: any) => a.cost.cost.value - b.cost.cost.value);
      const best = costs[0];
      const amt = best.cost.tradeAmount.value;
      const text =
        lang === 'en'
          ? `For a ${fmt(amt, 'en')} USD trade the cheapest is ${best.brokerName}: ${fmt(best.cost.cost.value, 'en')} USD (${fmt(best.cost.costPct.value, 'en')}%). Fees are placeholders.`
          : `Za kupovinu od ${fmt(amt, 'sr')} USD najjeftiniji je ${best.brokerName}: ${fmt(best.cost.cost.value, 'sr')} USD (${fmt(best.cost.costPct.value, 'sr')}%). Naknade su privremene.`;
      return { call: answerToolName('brokers'), args: { text } };
    },
  ]),
  [answerToolName('portfolio')]: sequence([
    { call: 'get_portfolio_pl' },
    (v) => {
      const lang = langOf(v.userMessage);
      const r = v.results.get_portfolio_pl;
      const text =
        lang === 'en'
          ? `Your portfolio P/L is ${fmt(r.totalPlPct.value, 'en')}% (${fmt(r.totalPl.value, 'en')} ${r.currency}).`
          : `Dobit/gubitak portfolija je ${fmt(r.totalPlPct.value, 'sr')}% (${fmt(r.totalPl.value, 'sr')} ${r.currency}).`;
      return { call: answerToolName('portfolio'), args: { text } };
    },
  ]),
  answer_client: sequence([
    { call: 'get_specialist_answers' },
    (v) => {
      const lang = langOf(v.userMessage);
      const r = v.results.get_specialist_answers;
      const parts: string[] = r.answers.map((a: { text: string }) => a.text);
      const text = parts.length
        ? parts.join(' ')
        : lang === 'en'
          ? 'I can help with your budget, the Kasica indicator, brokers and your portfolio. Ask me about any of them.'
          : 'Mogu da pomognem oko budžeta, Kasica indikatora, brokera i vašeg portfolija. Pitajte me bilo šta o tome.';
      return { call: 'answer_client', args: { text } };
    },
  ]),
};

