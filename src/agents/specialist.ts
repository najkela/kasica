import {
  createAgent,
  DeveloperMessageItem,
  ModelContext,
  type Agent,
  type SituationHandler,
  type Tool,
} from '@mozaik-ai/core';
import { DISCLAIMER_BOTH } from '../disclaimer.js';
import { markStart, publish, runOf, type KasicaContext } from '../runtime/context.js';
import { EV, type ReportRequestedPayload } from '../runtime/events.js';
import type { MockPolicy } from '../runtime/mock-runner.js';
import { FromSelf, handler, OnEvent } from '../runtime/specs.js';
import { answerToolName, chatMockPolicies, recording, specialistChatHandler } from './chat.js';
import type { AgentKey } from '../types.js';

export { ERROR_PREFIX } from '../runtime/events.js';
import { ERROR_PREFIX } from '../runtime/events.js';

export const COMMON_RULES = [
  'Hard rules:',
  '- Every number you mention must come from a tool result. Never invent, estimate or round numbers yourself; copy them as returned.',
  '- Synthetic or public data only. You only report: never place orders or move money.',
  `- Not financial advice. Disclaimer: "${DISCLAIMER_BOTH}"`,
  '- Finish by calling your submit tool exactly once. Do not answer in free text instead.',
].join('\n');

export function freshContext(instruction: string): ModelContext {
  return ModelContext.create().addContextItem(DeveloperMessageItem.create(instruction));
}

export function reportMarker(reportId: string): string {
  return `[report:${reportId}]`;
}

export type SpecialistSpec = {
  key: AgentKey;
  name: string;
  instruction: string;
  submitToolName: string;
  /** Tools bound to one report run (domain tools + the submit tool). */
  makeTools(ctx: KasicaContext, reportId: string, selfId: string): Tool[];
  prompt(ctx: KasicaContext, reportId: string): string;
  mockPolicy: MockPolicy;
  extraHandlers?(ctx: KasicaContext, selfId: () => string): SituationHandler[];
  /** Instruction for answering chat questions in this agent's domain. */
  chatInstruction?: string;
};

/** Tool definitions for the agent manifest (`getTools()`); invoke is never used from here. */
function manifestTools(ctx: KasicaContext, spec: SpecialistSpec): Tool[] {
  return spec.makeTools(ctx, 'manifest', 'manifest');
}

/**
 * Creates a Mozaik agent that starts its own loop on `report.requested` (fire-and-forget, never awaited)
 * and nudges itself once if the model ends without calling the submit tool.
 */
export function createSpecialist(ctx: KasicaContext, spec: SpecialistSpec): Agent {
  const instruction = `${spec.instruction}\n\n${COMMON_RULES}`;
  const loops = new Map<string, { reportId: string }>();
  const runs = new Map<string, { context: ModelContext; tools: Tool[]; retries: number }>();
  let agent: Agent;
  const selfId = () => agent.getId();

  const startReport: SituationHandler = handler(new OnEvent(EV.reportRequested), ({ event }) => {
    const { reportId } = event.payload as ReportRequestedPayload;
    markStart(ctx, spec.key, reportId);
    publish(ctx, selfId(), EV.agentStarted, { reportId, agent: spec.key });
    const context = freshContext(instruction);
    const tools = recording(spec.makeTools(ctx, reportId, selfId()), () =>
      reportId === ctx.state.currentReportId ? ctx.state.reportFacts : undefined,
    );
    runs.set(reportId, { context, tools, retries: 0 });
    // Fire-and-forget: the processor never awaits the loop.
    ctx.api.runLoop(selfId(), spec.prompt(ctx, reportId), { model: ctx.config.models[spec.key], context, tools });
  });

  const trackLoop: SituationHandler = handler(new OnEvent('message_received.started').and(new FromSelf()), ({ event }) => {
    const p = event.payload as { content?: string; loopId?: string };
    const m = /\[report:([^\]]+)\]/.exec(p.content ?? '');
    if (m && p.loopId) loops.set(p.loopId, { reportId: m[1]! });
  });

  const checkSubmitted: SituationHandler = handler(new OnEvent('model.answer').and(new FromSelf()), ({ event }) => {
    const p = event.payload as { loopId?: string; answer?: { content?: { text?: string } } };
    const loop = p.loopId ? loops.get(p.loopId) : undefined;
    if (!loop) return;
    loops.delete(p.loopId!);
    const { reportId } = loop;
    const run = runOf(ctx, spec.key, reportId);
    if (!run || run.finishedAt !== undefined || reportId !== ctx.state.currentReportId) return;
    const text = p.answer?.content?.text ?? '';
    const r = runs.get(reportId);
    if (!text.startsWith(ERROR_PREFIX) && r && r.retries < ctx.config.maxSubmitRetries) {
      r.retries += 1;
      ctx.api.runLoop(
        selfId(),
        `${reportMarker(reportId)} You ended without calling ${spec.submitToolName}. Call ${spec.submitToolName} now with your findings.`,
        { model: ctx.config.models[spec.key], context: r.context, tools: r.tools },
      );
      return;
    }
    const reason = text.startsWith(ERROR_PREFIX) ? text.slice(ERROR_PREFIX.length).trim() : `ended without ${spec.submitToolName}`;
    ctx.state.errors.push({ agent: spec.key, reportId, reason, at: new Date().toISOString() });
    publish(ctx, selfId(), EV.agentError, { reportId, agent: spec.key, reason });
  });

  agent = createAgent({
    name: spec.name,
    capabilities: ['inference', spec.key],
    instruction,
    tools: manifestTools(ctx, spec),
    handlers: [],
  });
  const chat =
    spec.key === 'judge'
      ? []
      : [
          specialistChatHandler(ctx, spec.key, selfId, `${spec.chatInstruction ?? spec.instruction}\n\n${COMMON_RULES.replace(/- Finish by calling your submit tool.*$/m, '- Finish by calling your answer tool.')}`, () =>
            spec.makeTools(ctx, 'chat', selfId()).filter((t) => t.name !== spec.submitToolName),
          ),
        ];
  agent.setHandlers([startReport, trackLoop, checkSubmitted, ...chat, ...(spec.extraHandlers?.(ctx, selfId) ?? [])]);
  ctx.ids[spec.key] = agent.getId();
  ctx.mockRunner?.register(spec.submitToolName, spec.mockPolicy);
  if (spec.key !== 'judge') ctx.mockRunner?.register(answerToolName(spec.key), chatMockPolicies[answerToolName(spec.key)]!);
  return agent;
}
