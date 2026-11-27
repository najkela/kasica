import { useCallback, useEffect, useState } from 'react';
import type { AgentEvent } from './api';
import type { Strings } from './App';

type Key = 'budget' | 'opportunities' | 'brokers' | 'portfolio' | 'judge';
type Lane = { status: 'idle' | 'working' | 'done' | 'error' | 'missing'; start?: number; end?: number; tool?: string; tools: number };
type Row = { at: number; who: string; type: string; detail?: string };
type NegRow = {
  at: number;
  kind: 'proposal' | 'rejected' | 'revised' | 'outcome';
  who?: string;
  text: string;
  ok?: boolean;
  round?: number;
  proposals?: { symbol: string; qty: number; amount: number }[];
  split?: { investable: number; positions: number; perPosition: number };
};
type Marker = { lane: Key; at: number; kind: 'ready' | 'reject'; label: string; symbols?: string[]; version?: number };

const KEYS: Key[] = ['budget', 'opportunities', 'brokers', 'portfolio', 'judge'];
const SPECIALISTS: Key[] = ['budget', 'opportunities', 'brokers', 'portfolio'];
const BY_NAME: Record<string, Key> = { Budget: 'budget', Opportunities: 'opportunities', Brokers: 'brokers', Portfolio: 'portfolio', Kasica: 'judge' };
const READY: Record<string, Key> = {
  'budget.ready': 'budget',
  'candidates.ready': 'opportunities',
  'brokers.ready': 'brokers',
  'portfolio.ready': 'portfolio',
  'report.ready': 'judge',
};
const SHOWN = /^(report\.|agent\.|candidate\.|question\.|answer\.|source_check|budget\.|candidates\.|brokers\.|portfolio\.|function_call\.started)/;

const emptyLanes = (): Record<Key, Lane> => Object.fromEntries(KEYS.map((k) => [k, { status: 'idle', tools: 0 }])) as Record<Key, Lane>;

export function useActivity() {
  const [lanes, setLanes] = useState<Record<Key, Lane>>(emptyLanes);
  const [rows, setRows] = useState<Row[]>([]);
  const [markers, setMarkers] = useState<Marker[]>([]);
  const [neg, setNeg] = useState<NegRow[]>([]);
  const [sizedVersions] = useState(() => new Set<number>());
  const [t0, setT0] = useState<number | null>(null);

  const onEvent = useCallback((e: AgentEvent) => {
    const at = new Date(e.at).getTime();
    const p = e.payload ?? {};
    const who = BY_NAME[e.producer];
    if (e.type === 'report.requested') {
      setT0(at);
      setLanes(emptyLanes());
      setRows([]);
      setMarkers([]);
      setNeg([]);
      sizedVersions.clear();
    }
    // Negotiation between agents 2, 1 and 3 (only proposals sized for the budget take part).
    if (e.type === 'candidates.ready' && p.sizedForBudget) {
      sizedVersions.add(p.version);
      setNeg((n) => [...n, { at, kind: 'proposal', who: 'opportunities', text: '', round: p.round ?? 0, proposals: p.proposals ?? [], split: p.split }]);
    }
    if (e.type === 'candidate.rejected' && sizedVersions.has(p.version)) {
      setNeg((n) => [...n, { at, kind: 'rejected', who: p.by === 'brokers' ? 'brokers' : 'budget', text: `${p.symbol}: ${p.reason ?? ''}` }]);
    }
    if (e.type === 'candidates.revised') setNeg((n) => [...n, { at, kind: 'revised', who: 'opportunities', text: p.reason ?? p.symbol }]);
    if (e.type === 'candidates.settled') setNeg((n) => [...n, { at, kind: 'outcome', who: 'opportunities', text: p.explanation ?? '', ok: p.result === 'passed' }]);
    setLanes((prev) => {
      const next = { ...prev };
      const upd = (k: Key, patch: Partial<Lane>) => (next[k] = { ...next[k], ...patch });
      if (e.type === 'agent.started' && p.agent) upd(p.agent === 'judge' ? 'judge' : p.agent, { status: 'working', start: at, end: undefined, tools: 0, tool: undefined });
      if (READY[e.type]) {
        const k = READY[e.type]!;
        if (next[k].status === 'working' || e.type !== 'candidates.ready') upd(k, { status: 'done', end: next[k].end ?? at });
      }
      if (e.type === 'function_call.started' && who && next[who].status === 'working') upd(who, { tool: p.tool, tools: next[who].tools + 1 });
      if (e.type === 'agent.error' && p.agent) upd(p.agent, { status: 'error', end: at });
      if (e.type === 'report.timeout') for (const k of p.missing ?? []) upd(k, { status: 'missing', end: at });
      return next;
    });
    if (READY[e.type]) {
      const v = typeof p.version === 'number' ? ` v${p.version}` : '';
      setMarkers((m) => [...m, { lane: READY[e.type]!, at, kind: 'ready', label: `${e.type}${v}` }]);
    }
    if (e.type === 'candidate.rejected') {
      const lane: Key = p.by === 'brokers' ? 'brokers' : 'budget';
      setMarkers((m) => [...m, { lane, at, kind: 'reject', label: '', symbols: [String(p.symbol)], version: p.version }]);
    }
    if (SHOWN.test(e.type)) {
      const detail =
        e.type === 'function_call.started'
          ? p.tool
          : e.type === 'candidate.rejected'
            ? `${p.symbol} · ${p.by}${p.reason ? ` · ${p.reason}` : ''}`
            : e.type === 'report.timeout'
              ? (p.missing ?? []).join(', ')
              : undefined;
      setRows((r) => [...r.slice(-120), { at, who: e.producer, type: e.type, detail }]);
    }
  }, []);

  return { lanes, rows, markers, neg, t0, onEvent };
}

/** Rejections published at (almost) the same moment share one marker: "✕ TSLA, JNJ (v2)". */
function groupMarkers(ms: Marker[], span: number): Marker[] {
  const out: Marker[] = [];
  for (const m of ms) {
    const prev = out.at(-1);
    if (prev?.kind === 'reject' && m.kind === 'reject' && prev.version === m.version && Math.abs(m.at - prev.at) < span * 0.03) {
      prev.symbols = [...(prev.symbols ?? []), ...(m.symbols ?? [])];
    } else out.push({ ...m });
  }
  for (const m of out) {
    if (m.kind === 'reject') m.label = `✕ ${(m.symbols ?? []).join(', ')}${typeof m.version === 'number' ? ` (v${m.version})` : ''}`;
  }
  return out;
}

function niceStep(span: number): number {
  const raw = span / 6;
  const pow = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (raw <= m * pow) return m * pow;
  return 10 * pow;
}
const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(ms % 1000 === 0 ? 0 : 1)} s` : `${ms} ms`);

const num = (x: number) => x.toLocaleString(document.documentElement.lang === 'en' ? 'en-US' : 'sr-Latn-RS', { maximumFractionDigits: 2 });

/** "50% of free capital (558,42 USD) ÷ 3 positions = 186,14 USD per position — " (numbers from the event payload). */
function splitText(sp: NegRow['split'], t: Strings): string {
  if (!sp) return '';
  const tpl = sp.positions > 1 ? t.negotiation.splitMany : t.negotiation.splitOne;
  return `${tpl.replace('{inv}', num(sp.investable)).replace('{n}', String(sp.positions)).replace('{per}', num(sp.perPosition))} — `;
}

export function Activity({ state, t }: { state: ReturnType<typeof useActivity>; t: Strings }) {
  const { lanes, rows, markers, neg, t0 } = state;
  const [now, setNow] = useState(Date.now());
  const running = KEYS.some((k) => lanes[k].status === 'working');
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 80);
    return () => clearInterval(id);
  }, [running]);

  const ends = KEYS.map((k) => lanes[k].end ?? (lanes[k].status === 'working' ? now : 0));
  const span = t0 ? Math.max(500, Math.max(...ends, ...markers.map((m) => m.at)) - t0) * 1.04 : 1000;
  const pos = (x: number) => Math.max(0, Math.min(100, ((x - (t0 ?? x)) / span) * 100));
  const step = niceStep(span);
  const ticks: number[] = [];
  for (let x = 0; x <= span; x += step) ticks.push(x);
  const allDone = SPECIALISTS.every((k) => lanes[k].status === 'done');
  const allReadyAt = allDone ? Math.max(...SPECIALISTS.map((k) => lanes[k].end ?? 0)) : undefined;
  const judge = lanes.judge;

  return (
    <section className="panel activity" aria-label={t.activity}>
      <div className="panel-head">
        <h2>{t.activity}</h2>
        <p className="muted small">{t.activityHint}</p>
      </div>
      <div className="gantt">
        <div className="gantt-axis">
          <div className="gantt-label" />
          <div className="gantt-track axis">
            {t0 &&
              ticks.map((x) => (
                <span key={x} className="tick" style={{ left: `${(x / span) * 100}%` }}>
                  {fmtMs(x)}
                </span>
              ))}
          </div>
        </div>
        {KEYS.map((k) => {
          const l = lanes[k];
          const end = l.end ?? (l.status === 'working' ? now : l.start);
          return (
            <div key={k} className={`gantt-row lane-${k} ${l.status}`}>
              <div className="gantt-label">
                <span className="agent-no">{t.agentNo[k]}</span>
                <span className="agent-name">
                  <b>{t.agents[k]}</b>
                  <span className="muted small status">
                    {t.status[l.status]}
                    {l.status === 'working' && l.tool ? ` · ${l.tool}` : ''}
                    {l.status !== 'working' && l.start !== undefined && end !== undefined ? ` · ${fmtMs(Math.round(end - l.start))}` : ''}
                  </span>
                </span>
              </div>
              <div className="gantt-track">
                {t0 && ticks.map((x) => <span key={x} className="grid-line" style={{ left: `${(x / span) * 100}%` }} />)}
                {k === 'judge' && t0 && (judge.start !== undefined || running) && (
                  <div
                    className="wait"
                    style={{ left: 0, width: `${pos(judge.start ?? now)}%` }}
                    title={t.waitsForFour}
                  >
                    <span>{t.waitsForFour}</span>
                  </div>
                )}
                {l.start !== undefined && end !== undefined && (
                  <div className="bar" style={{ left: `${pos(l.start)}%`, width: `max(4px, ${pos(end) - pos(l.start)}%)` }} />
                )}
                {groupMarkers(markers.filter((m) => m.lane === k), span)
                  .map((m, i) => (
                    <span
                      key={i}
                      className={`marker ${m.kind}`}
                      style={{ left: `${pos(m.at)}%` }}
                      title={`${m.label} · +${Math.round(m.at - (t0 ?? m.at))} ms`}
                    >
                      {m.kind === 'reject' && <span className={`marker-label ${pos(m.at) > 70 ? 'left' : ''}`}>{m.label}</span>}
                    </span>
                  ))}
                {allReadyAt && <span className="all-ready" style={{ left: `${pos(allReadyAt)}%` }} title={t.allReady} />}
              </div>
            </div>
          );
        })}
        {allReadyAt && (
          <div className="gantt-row legend-row">
            <div className="gantt-label" />
            <div className="gantt-track bare">
              <span className={`all-ready-label ${pos(allReadyAt) > 55 ? 'left' : ''}`} style={{ left: `${pos(allReadyAt)}%` }}>
                ↑ {t.allReady} (+{Math.round(allReadyAt - (t0 ?? 0))} ms)
              </span>
            </div>
          </div>
        )}
      </div>
      <div className="gantt-legend small muted">
        <span>
          <i className="lg bar-lg" /> {t.status.working}
        </span>
        <span>
          <i className="lg ready-lg" /> *.ready
        </span>
        <span>
          <i className="lg reject-lg" /> {t.rejectedMarker} (candidate.rejected)
        </span>
        <span>
          <i className="lg wait-lg" /> {t.waitsForFour}
        </span>
      </div>
      {neg.length > 0 && (
        <div className="negotiation">
          <h3>{t.negotiation.title}</h3>
          <ol>
            {neg.map((r, i) => (
              <li key={i} className={`neg-${r.kind}${r.ok === false ? ' neg-none' : ''}`}>
                <span className="neg-kind">{t.negotiation[r.kind]}</span>
                <span className="neg-who">{t.agents[(r.who ?? 'judge') as Key]}</span>
                <span className="neg-text">
                  {r.kind === 'proposal'
                    ? `${t.negotiation.round} ${r.round}: ${splitText(r.split, t)}${(r.proposals ?? []).map((x) => `${x.symbol} ${num(x.qty)} ${t.negotiation.shares} = ${num(x.amount)} USD`).join('; ') || '—'}`
                    : r.text}
                </span>
                <span className="muted mono">+{t0 ? Math.max(0, r.at - t0) : 0} ms</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      <details className="event-log">
        <summary>
          {t.eventLog} ({rows.length})
        </summary>
        <ol className="events">
          {rows
            .slice()
            .reverse()
            .map((r, i) => (
              <li key={`${r.at}-${i}`} className={r.type === 'candidate.rejected' ? 'rej' : ''}>
                <span className="muted mono">+{t0 ? Math.max(0, r.at - t0) : 0} ms</span> <b>{r.who}</b> <span className="mono">{r.type}</span>
                {r.detail && <span className="muted"> · {r.detail}</span>}
              </li>
            ))}
        </ol>
      </details>
    </section>
  );
}
