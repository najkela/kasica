import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createKasica } from '../src/runtime/kasica.js';
import { SPECIALISTS } from '../src/types.js';

describe('runtime skeleton: concurrency', () => {
  it('starts agents 1–4 before any finishes; agent 5 starts only after all four *.ready', async () => {
    const logDir = mkdtempSync(join(tmpdir(), 'kasica-'));
    const k = createKasica({ mode: 'mock', logDir, mock: { seed: 7, minDelayMs: 10, maxDelayMs: 40 } });
    const report = await k.requestReport();
    const runs = k.state.agentRuns.filter((r) => r.reportId === report.id);

    const specialists = SPECIALISTS.map((key) => runs.find((r) => r.agent === key)!);
    expect(specialists.every((r) => r && r.finishedAt !== undefined)).toBe(true);
    const lastStart = Math.max(...specialists.map((r) => r.startedAt));
    const firstFinish = Math.min(...specialists.map((r) => r.finishedAt!));
    expect(lastStart).toBeLessThan(firstFinish);

    const judge = runs.find((r) => r.agent === 'judge')!;
    const lastReady = Math.max(...specialists.map((r) => r.finishedAt!));
    expect(judge.startedAt).toBeGreaterThanOrEqual(lastReady);
    expect(report.cards).toHaveLength(5);

    // Observer: every event lands in the JSONL log and the timeline.
    const lines = readFileSync(k.logFile!, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const types = lines.map((l) => l.type);
    for (const t of ['report.requested', 'budget.ready', 'candidates.ready', 'brokers.ready', 'portfolio.ready', 'report.ready']) {
      expect(types).toContain(t);
    }
    expect(k.state.timeline.some((t) => t.event === 'report.ready')).toBe(true);
    // In event order, all four agent.started come before the first *.ready.
    const firstReady = types.findIndex((t) => t.endsWith('.ready'));
    const starts = lines.map((l, i) => (l.type === 'agent.started' && l.payload.agent !== 'judge' ? i : -1)).filter((i) => i >= 0);
    expect(starts).toHaveLength(4);
    expect(Math.max(...starts)).toBeLessThan(firstReady);
  });

  it('runs are isolated: two sessions do not share state', async () => {
    const a = createKasica({ logDir: null });
    const b = createKasica({ logDir: null });
    await a.requestReport();
    expect(b.state.agentRuns).toHaveLength(0);
  });
});
