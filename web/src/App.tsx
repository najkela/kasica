import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type AgentEvent, type Currency, type Lang, type ReplayInfo, type Report, type Settings, type Summary } from './api';
import { Activity, useActivity } from './Activity';
import { Cards } from './Cards';
import { Chat } from './Chat';
import { DataPage } from './DataPage';
import { Purchase } from './Purchase';
import { fmtNum } from './format';
import en from './i18n/en.json';
import sr from './i18n/sr.json';
import { rejectionLog } from '../../src/negotiation-log';

/** Every rejection from every round; reports recorded before `rejectionLog` existed derive it from their negotiation. */
const rejectionsOf = (r: Report) => r.rejectionLog ?? rejectionLog(r.negotiation, r.rejections);

export type Strings = typeof sr;
const STRINGS: Record<Lang, Strings> = { sr, en };
const CURRENCIES: Currency[] = ['RSD', 'USD', 'EUR'];

/** Hash routes: #/ (report) and #/data or #/data/<section>. */
function useRoute() {
  const read = () => window.location.hash.replace(/^#\/?/, '');
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function App() {
  const [settings, setSettings] = useState<Settings>({ lang: 'sr', livingCurrency: 'RSD', investCurrency: 'USD' });
  const [report, setReport] = useState<Report | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ mode?: string; market?: string; replay?: ReplayInfo }>({});
  const activity = useActivity();
  const route = useRoute();
  const t = STRINGS[settings.lang];
  const onEventRef = useRef(activity.onEvent);
  onEventRef.current = activity.onEvent;

  useEffect(() => {
    api
      .settings()
      .then((s) => {
        setSettings(s);
        document.documentElement.lang = s.lang;
      })
      .catch(() => undefined);
    api.summary().then(setSummary).catch(() => undefined);
    const es = new EventSource('/api/events');
    es.addEventListener('hello', (e) => setMeta(JSON.parse((e as MessageEvent).data)));
    es.addEventListener('agent', (e) => onEventRef.current(JSON.parse((e as MessageEvent).data) as AgentEvent));
    return () => es.close();
  }, []);

  const runReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    if (window.location.hash.startsWith('#/data')) window.location.hash = '#/';
    try {
      const r = await api.report();
      setReport(r.report);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const change = async (patch: Partial<Settings>) => {
    const s = await api.saveSettings(patch);
    setSettings(s);
    document.documentElement.lang = s.lang;
    api.summary().then(setSummary).catch(() => undefined);
    // Cards are built server-side in the chosen language and currencies — except in replay, where the report is recorded.
    if (report && meta.mode !== 'replay') void runReport();
  };

  const onData = route.startsWith('data');
  const fc = summary?.freeCapital;

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="#/">
            <span className="logo" aria-hidden>
              K
            </span>
            <span>
              <b>Kasica</b>
              <span className="tagline">{t.tagline}</span>
            </span>
          </a>
          <nav className="tabs" aria-label="Kasica">
            <a href="#/" className={onData ? '' : 'active'}>
              {t.navReport}
            </a>
            <a href="#/data" className={onData ? 'active' : ''}>
              {t.navData}
            </a>
          </nav>
          <div className="controls">
            <label>
              <span>{t.language}</span>
              <select value={settings.lang} onChange={(e) => change({ lang: e.target.value as Lang })}>
                <option value="sr">Srpski</option>
                <option value="en">English</option>
              </select>
            </label>
            <label>
              <span>{t.livingCurrency}</span>
              <select value={settings.livingCurrency} onChange={(e) => change({ livingCurrency: e.target.value as Currency })}>
                {CURRENCIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label>
              <span>{t.investCurrency}</span>
              <select value={settings.investCurrency} onChange={(e) => change({ investCurrency: e.target.value as Currency })}>
                {CURRENCIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </header>

      {meta.replay && (
        <div className="replay-banner" role="status">
          <b>⏺ {t.replay.title}</b>
          <span>
            {t.replay.recorded} {new Date(meta.replay.recordedAt).toLocaleString(settings.lang === 'sr' ? 'sr-Latn-RS' : 'en-GB')} · {t.replay.models}:{' '}
            {meta.replay.models.join(', ')} · {meta.replay.llm.calls} {t.replay.calls}
          </span>
          <span className="muted">{t.replay.note}</span>
        </div>
      )}
      <main className="content">
        {onData ? (
          <DataPage t={t} lang={settings.lang} section={route.split('/')[1]} />
        ) : (
          <>
            <section className="hero">
              <div className="hero-figure">
                <span className="eyebrow">{t.freeCapital}</span>
                <div className="big-number">
                  {fc ? fmtNum(fc.value, settings.lang, 0) : '…'} <span className="cur">{summary?.currency ?? ''}</span>
                </div>
                {fc && (
                  <div className="hero-meta">
                    <span className="badge">{t.syntheticBadge}</span>
                    <span className="muted small">
                      {t.asOf} {fc.asOf} ·{' '}
                      <a href="#/data/statement">{t.dataSources} →</a>
                    </span>
                  </div>
                )}
                {summary && (
                  <p className="muted small hero-sub">
                    {t.balance}: {fmtNum(summary.balance.value, settings.lang, 0)} {summary.currency} · {t.buffer}:{' '}
                    {fmtNum(summary.buffer.value, settings.lang, 0)} {summary.currency}. {t.freeCapitalHint}
                  </p>
                )}
              </div>
              <div className="hero-action">
                <button className="primary big" onClick={runReport} disabled={loading}>
                  {loading ? (
                    <>
                      <span className="spinner" aria-hidden /> {meta.replay ? t.replay.playing : t.working}
                    </>
                  ) : meta.replay ? (
                    t.replay.play
                  ) : report ? (
                    t.rerun
                  ) : (
                    t.report
                  )}
                </button>
                <p className="muted small">{t.heroCta}</p>
              </div>
            </section>

            <Activity state={activity} t={t} />

            <div className="grid">
              <section className="cards-col">
                {error && (
                  <div className="alert">
                    {t.error}: {error}
                  </div>
                )}
                {report ? <Cards report={report} t={t} lang={settings.lang} /> : <div className="empty">{t.empty}</div>}
                {report && (
                  <div className="panel checks">
                    <h2>{t.crossChecks}</h2>
                    {rejectionsOf(report).length === 0 ? (
                      <p className="muted">{t.noRejections}</p>
                    ) : (
                      <ul className="reject-list">
                        {rejectionsOf(report).map((r, i) => (
                          <li key={`${r.version ?? ''}-${r.symbol}-${r.by}-${i}`}>
                            {'round' in r && typeof r.round === 'number' && <span className="chip">{t.negotiation.round} {r.round}</span>}
                            <span className="chip reject">✕ {r.symbol}</span>
                            <span>
                              {t.rejectedBy} <b>{t.agents[r.by === 'budget' ? 'budget' : 'brokers']}</b>: {r.reason}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <h2>{t.sourceCheck}</h2>
                    {report.removedUnsourced.length === 0 ? (
                      <p className="muted">✓ {t.sourceCheckOk}</p>
                    ) : (
                      <ul>
                        {report.removedUnsourced.map((x) => (
                          <li key={x}>{x}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>

              <aside className="side-col">
                <Chat t={t} lang={settings.lang} suggestions={meta.replay?.questions} />
                <Purchase t={t} />
              </aside>
            </div>
          </>
        )}
      </main>

      <footer className="footer" role="contentinfo">
        <div className="footer-inner">
          <span className="disclaimer-text">⚠ {t.disclaimer}</span>
          <span className="muted small">
            {t.mode}: {meta.mode === 'replay' ? t.replay.mode : (meta.mode ?? '…')} · {t.market}: {meta.market ?? '…'}
          </span>
        </div>
      </footer>
    </div>
  );
}
