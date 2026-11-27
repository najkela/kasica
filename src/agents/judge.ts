import { createAgent, type Agent, type SituationHandler } from '@mozaik-ai/core';
import { markFinish, markStart, publish, type KasicaContext } from '../runtime/context.js';
import { ERROR_PREFIX, EV, READY_EVENTS, type ReadyPayload, type ReportRequestedPayload } from '../runtime/events.js';
import { sequence } from '../runtime/mock-runner.js';
import { FromSelf, handler, OnEvent } from '../runtime/specs.js';
import { SPECIALISTS, type Rejection, type SpecialistKey } from '../types.js';
import { allowedForTurn, chatMockPolicies, conversationText, reportText, turnOf, unknownQuestionAnswer, withDisclaimer, type QuestionPayload } from './chat.js';
import { toLatin } from './script.js';
import { checkText, redacted } from './numbers.js';
import { buildDraft, draftForModel, finalizeReport, type Draft } from './report.js';
import { COMMON_RULES, freshContext, reportMarker } from './specialist.js';
import { codeTool } from './tools.js';

type Pending = {
  reportId: string;
  ready: Set<SpecialistKey>;
  failed: Set<SpecialistKey>;
  candidatesSeen: boolean;
  started: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

const KEY_BY_EVENT = new Map<string, SpecialistKey>(
  Object.entries(READY_EVENTS).map(([k, ev]) => [ev, k as SpecialistKey]),
);

export const JUDGE_INSTRUCTION = `You are Kasica, the main agent and judge — the client's only point of contact.
Four specialist agents (budget, opportunities, brokers, portfolio) work in parallel and check each other.
For a report: call get_report_inputs (verified cards built by code), then submit_report with one or two calm,
plain-language sentences per card in the client's language, plus a short "main" summary that ends by asking how you can help.
For a chat question: call get_specialist_answers (it also gives the recent conversation and the latest report), then
answer_client in the client's language with 5–10 sentences: (1) the first sentence answers exactly what was asked
(rent → the rent; entertainment → entertainment spending); (2) the key numbers with a comparison
(plan, previous month, other brokers or other stocks); (3) what it means for the client; (4) end with one suggested next
question ("Možete pitati i: …" / "You could also ask: …"). Use the conversation for follow-ups such as "and at the other
broker?". If no specialist answered, say briefly what Kasica can help with (budget, Kasica indicator, brokers, portfolio)
and give 3–4 example questions. Write Serbian in Latin script; code converts it to Cyrillic when the client wrote in
Cyrillic. Do not write the not-financial-advice disclaimer; code adds it once. Never recommend buying or selling.
Use only numbers that appear in the inputs; never compute new ones.`;

export function createJudgeAgent(ctx: KasicaContext): Agent {
  const pending = new Map<string, Pending>();
  const answered = new Set<string>();
  const chatTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const drafts = new Map<string, { draft: Draft; missing: SpecialistKey[] }>();
  const chatLoops = new Map<string, () => string>();
  const genericAnswer = (lang = ctx.state.settings.lang) => unknownQuestionAnswer(lang);
  let agent: Agent;
  const selfId = () => agent.getId();
  const instruction = `${JUDGE_INSTRUCTION}\n\n${COMMON_RULES}`;

  // ---------------- report ----------------
  function start(reportId: string, reason: 'all-ready' | 'timeout'): void {
    const p = pending.get(reportId);
    if (!p || p.started || reportId !== ctx.state.currentReportId) return;
    p.started = true;
    if (p.timer) clearTimeout(p.timer);
    const missing = SPECIALISTS.filter((k) => !p.ready.has(k));
    if (missing.length > 0) publish(ctx, selfId(), EV.reportTimeout, { reportId, missing, reason });
    markStart(ctx, 'judge', reportId);
    publish(ctx, selfId(), EV.agentStarted, { reportId, agent: 'judge' });
    applyRejections(ctx);
    const draft = buildDraft(ctx, missing);
    if (draft.removed.length) publish(ctx, selfId(), EV.unsourcedRemoved, { reportId, removed: draft.removed });
    drafts.set(reportId, { draft, missing });
    // Safety net: if the judge model stalls, publish the code-built report without comments.
    setTimeout(() => finishReport(reportId, {}, 'judge timeout'), ctx.config.reportTimeoutMs);
    ctx.api.runLoop(
      selfId(),
      `${reportMarker(reportId)} Language: ${ctx.state.settings.lang}. Build the report. Missing agents: ${missing.join(', ') || 'none'}.`,
      { model: ctx.config.models.judge, context: freshContext(instruction), tools: reportTools(reportId, missing, draft) },
    );
  }

  function reportTools(reportId: string, missing: SpecialistKey[], draft: Draft | undefined) {
    return [
      codeTool('get_report_inputs', 'The five report cards as verified by code (headline + facts).', {}, [], () =>
        draft ? { lang: ctx.state.settings.lang, cards: draftForModel(draft), missingAgents: missing } : { error: 'no report in progress' },
      ),
      codeTool(
        'submit_report',
        'Submit one short comment per card (ids: budget, opportunities, broker, portfolio, main). Numbers must appear in get_report_inputs.',
        {
          budget: { type: 'string' },
          opportunities: { type: 'string' },
          broker: { type: 'string' },
          portfolio: { type: 'string' },
          main: { type: 'string' },
        },
        ['main'],
        (args) => {
          if (!draft || reportId !== ctx.state.currentReportId) return { ok: false, reason: 'stale report' };
          if (ctx.state.report?.id === reportId) return { ok: false, reason: 'already submitted' };
          const report = finishReport(reportId, (args ?? {}) as Record<string, string>);
          return { ok: true, cards: report?.cards.length };
        },
      ),
    ];
  }

  /** Publishes the report once (model comments are optional — every number is already in the code-built cards). */
  function finishReport(reportId: string, comments: Record<string, string>, fallbackReason?: string) {
    const d = drafts.get(reportId);
    if (!d || ctx.state.report?.id === reportId || reportId !== ctx.state.currentReportId) return undefined;
    const report = finalizeReport(ctx, reportId, d.missing, d.draft, comments);
    ctx.state.report = report;
    markFinish(ctx, 'judge', reportId);
    if (fallbackReason) {
      ctx.state.errors.push({ agent: 'judge', reportId, reason: fallbackReason, at: new Date().toISOString() });
      publish(ctx, selfId(), EV.agentError, { reportId, agent: 'judge', reason: `${fallbackReason}; report published without model comments` });
    }
    if (report.removedUnsourced.length > d.draft.removed.length) {
      publish(ctx, selfId(), EV.unsourcedRemoved, { reportId, removed: report.removedUnsourced.slice(d.draft.removed.length) });
    }
    publish(ctx, selfId(), EV.reportReady, { reportId, cards: report.cards.length, removed: report.removedUnsourced.length });
    return report;
  }

  /** Chat fallback: deliver the specialists' number-checked answers (or a generic line) once. */
  function finishChat(questionId: string, text: string): void {
    const turn = turnOf(ctx, questionId);
    if (!turn || turn.answer) return;
    const r = checkText(text, allowedForTurn(ctx, turn));
    turn.removed = r.removed.map((x) => redacted(x));
    const fallback = turn.lang === 'en' ? 'I could not verify the numbers for this answer.' : 'Nisam mogao da proverim brojeve za ovaj odgovor.';
    turn.answer = withDisclaimer(r.text || fallback, turn.cyrillic);
    if (turn.removed.length) publish(ctx, selfId(), EV.unsourcedRemoved, { questionId, removed: turn.removed });
    publish(ctx, selfId(), EV.answerReady, { questionId, answer: turn.answer });
  }

  /** Run after the current fan-out so that synchronous cross-checks of the same event are already applied. */
  function check(reportId: string): void {
    setTimeout(() => {
      const p = pending.get(reportId);
      if (!p || p.started) return;
      if (SPECIALISTS.every((k) => p.ready.has(k) || p.failed.has(k))) start(reportId, 'all-ready');
    }, 0);
  }

  // ---------------- chat ----------------
  function compose(questionId: string): void {
    const turn = turnOf(ctx, questionId);
    if (!turn || answered.has(questionId)) return;
    answered.add(questionId);
    clearTimeout(chatTimers.get(questionId));
    // Fresh context per question: memory comes from get_specialist_answers (recent conversation + latest report).
    const chatContext = freshContext(instruction);
    const tools = [
      codeTool('get_specialist_answers', 'Answers from the specialist agents that took this question, the recent conversation and the latest report.', {}, [], () => ({
        question: toLatin(turn.question),
        answers: turn.partials,
        recentConversation: conversationText(ctx, questionId),
        latestReport: reportText(ctx),
        claimedBy: turn.claims,
        hasReport: Boolean(ctx.state.report),
      })),
      codeTool('answer_client', 'Send the final answer to the client.', { text: { type: 'string' } }, ['text'], ({ text }) => {
        if (turn.answer) return { ok: false, reason: 'already answered' };
        finishChat(questionId, String(text ?? ''));
        return { ok: true };
      }),
    ];
    const partialsText = () => turn.partials.map((p) => p.text).join(' ') || genericAnswer(turn.lang);
    setTimeout(() => finishChat(questionId, partialsText()), ctx.config.chatTimeoutMs);
    chatLoops.set(questionId, partialsText);
    ctx.api.runLoop(
      selfId(),
      `[chat:${questionId}] Language: ${turn.lang}. The client asks: "${toLatin(turn.question)}". Use get_specialist_answers, then answer_client (5–10 sentences, end with one suggested next question).`,
      { model: ctx.config.models.judge, context: chatContext, tools },
    );
  }

  const loops = new Map<string, { kind: 'report' | 'chat'; id: string }>();
  const handlers: SituationHandler[] = [
    handler(new OnEvent('message_received.started').and(new FromSelf()), ({ event }) => {
      const p = event.payload as { content?: string; loopId?: string };
      const m = /^\[(report|chat):([^\]]+)\]/.exec(p.content ?? '');
      if (m && p.loopId) loops.set(p.loopId, { kind: m[1] as 'report' | 'chat', id: m[2]! });
    }),
    // If the judge's loop ends (or its inference fails) without submitting, never leave the client hanging.
    handler(new OnEvent('model.answer').and(new FromSelf()), ({ event }) => {
      const p = event.payload as { loopId?: string; answer?: { content?: { text?: string } } };
      const loop = p.loopId ? loops.get(p.loopId) : undefined;
      if (!loop) return;
      loops.delete(p.loopId!);
      const text = p.answer?.content?.text ?? '';
      const reason = text.startsWith(ERROR_PREFIX) ? text.slice(ERROR_PREFIX.length).trim() : 'judge ended without submitting';
      if (loop.kind === 'report') finishReport(loop.id, {}, reason);
      else finishChat(loop.id, chatLoops.get(loop.id)?.() ?? genericAnswer());
    }),
    handler(new OnEvent(EV.reportRequested), ({ event }) => {
      const { reportId } = event.payload as ReportRequestedPayload;
      const p: Pending = { reportId, ready: new Set(), failed: new Set(), candidatesSeen: false, started: false };
      p.timer = setTimeout(() => start(reportId, 'timeout'), ctx.config.reportTimeoutMs);
      pending.set(reportId, p);
    }),
    handler(new OnEvent(...Object.values(READY_EVENTS)), ({ event }) => {
      const payload = event.payload as ReadyPayload;
      const p = pending.get(payload.reportId);
      const key = KEY_BY_EVENT.get(event.type);
      if (!p || !key) return;
      if (key === 'opportunities') {
        p.candidatesSeen = true;
        // Candidates count as ready once the negotiation is settled (candidates.settled), or if the budget agent failed.
        if (!p.failed.has('budget')) return;
      }
      p.ready.add(key);
      check(p.reportId);
    }),
    handler(new OnEvent(EV.candidatesSettled), ({ event }) => {
      const { reportId } = event.payload as { reportId: string };
      const p = pending.get(reportId);
      if (!p) return;
      p.ready.add('opportunities');
      check(reportId);
    }),
    handler(new OnEvent(EV.agentError), ({ event }) => {
      const { reportId, agent: key } = event.payload as { reportId: string; agent: SpecialistKey };
      const p = pending.get(reportId);
      if (!p) return;
      p.failed.add(key);
      if (key === 'budget' && p.candidatesSeen) p.ready.add('opportunities');
      check(reportId);
    }),
    handler(new OnEvent(EV.candidateRejected), ({ event }) => {
      // Agent 5 collects the cross-check verdicts of agents 1 and 3 and applies them when the report starts.
      const r = event.payload as Rejection;
      if (r.reportId !== ctx.state.currentReportId) return;
      const dup = ctx.state.rejections.some((x) => x.symbol === r.symbol && x.by === r.by && x.version === r.version);
      if (!dup) ctx.state.rejections.push({ symbol: r.symbol, by: r.by, reason: r.reason, reportId: r.reportId, version: r.version });
    }),
    handler(new OnEvent(EV.questionAsked), ({ event }) => {
      const { questionId } = event.payload as QuestionPayload;
      // Specialists claim synchronously during this same fan-out; look at the claims one tick later.
      setTimeout(() => {
        const turn = turnOf(ctx, questionId);
        if (!turn) return;
        if (turn.claims.length === 0 || turn.partials.length >= turn.claims.length) compose(questionId);
        else chatTimers.set(questionId, setTimeout(() => compose(questionId), ctx.config.chatTimeoutMs));
      }, 0);
    }),
    handler(new OnEvent(EV.answerPartial), ({ event }) => {
      const { questionId } = event.payload as { questionId: string };
      const turn = turnOf(ctx, questionId);
      if (turn && turn.partials.length >= turn.claims.length) compose(questionId);
    }),
  ];

  agent = createAgent({
    name: 'Kasica',
    capabilities: ['inference', 'judge', 'chat'],
    instruction,
    tools: reportTools('manifest', [], undefined),
    handlers,
  });
  ctx.ids.judge = agent.getId();
  ctx.mockRunner?.register(
    'submit_report',
    sequence([{ call: 'get_report_inputs' }, (v) => ({ call: 'submit_report', args: mockComments(v.results.get_report_inputs) })], () => 'Report submitted.'),
  );
  ctx.mockRunner?.register('answer_client', chatMockPolicies.answer_client!);
  return agent;
}

/**
 * Agent 5 applies the cross-check verdicts (agents 1 and 3) that refer to the current candidate set.
 * Verdicts on an older version (e.g. before the budget resize) are dropped.
 */
export function applyRejections(ctx: KasicaContext): void {
  const s = ctx.state;
  const current = s.rejections.filter((r) => r.reportId === s.currentReportId && (r.version === undefined || r.version === s.candidatesVersion));
  s.rejections = current;
  s.candidates = s.candidates.map((c) => {
    const mine = current.filter((r) => r.symbol === c.symbol);
    return mine.length ? { ...c, status: 'rejected', rejections: mine } : c;
  });
}

function mockComments(inputs: { lang: 'sr' | 'en'; missingAgents: string[] }): Record<string, string> {
  const en = inputs.lang === 'en';
  const missing = inputs.missingAgents.length;
  return {
    budget: en ? 'Your budget is checked against the plan and the statement.' : 'Budžet je proveren u odnosu na plan i izvod.',
    opportunities: en
      ? 'Candidates passed the budget and broker-cost checks of the other agents before reaching you.'
      : 'Kandidati su prošli proveru budžeta i troškova brokera kod drugih agenata pre nego što su stigli do vas.',
    broker: en
      ? 'Fees come from the brokers’ published tariffs; a fee a broker does not publish is shown as not published.'
      : 'Naknade su iz objavljenih tarifa brokera; naknada koju broker ne objavljuje prikazana je kao „nije objavljeno”.',
    portfolio: en ? 'Profit and loss use the latest market snapshot.' : 'Dobit i gubitak su izračunati iz poslednjeg tržišnog snimka.',
    main: missing
      ? en
        ? 'Some agents did not answer in time; their cards are marked. How can I help?'
        : 'Neki agenti nisu odgovorili na vreme; njihove kartice su označene. Kako mogu da pomognem?'
      : en
        ? 'All four analyses are finished and cross-checked. How can I help?'
        : 'Sve četiri analize su završene i međusobno proverene. Kako mogu da pomognem?',
  };
}
