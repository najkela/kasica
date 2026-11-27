import { useEffect, useState } from 'react';
import type { Lang, Report } from './api';
import type { Strings } from './App';

type Card = Report['cards'][number];

/** Which part of the Data & sources page backs each card. */
const SOURCE_SECTION: Record<string, string> = { budget: 'statement', opportunities: 'market', broker: 'brokers', portfolio: 'portfolio', main: 'files' };
const NO: Record<string, string> = { budget: '1', opportunities: '2', broker: '3', portfolio: '4', main: '5' };

function fmtValue(v: Card['details'][number]['value'], lang: Lang, t: Strings): string {
  if (typeof v === 'number') return v.toLocaleString(lang === 'sr' ? 'sr-Latn-RS' : 'en-US', { maximumFractionDigits: 4 });
  if (typeof v === 'boolean') return v ? (lang === 'sr' ? 'da' : 'yes') : lang === 'sr' ? 'ne' : 'no';
  return v === null ? t.notPublished : String(v);
}

export function Cards({ report, t, lang }: { report: Report; t: Strings; lang: Lang }) {
  const [open, setOpen] = useState<Card | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      <div className="cards">
        {report.cards.map((c) => (
          <article key={c.id} className={`card card-${c.id}${c.missing ? ' missing' : ''}`}>
            <header>
              <h2>
                <span className="agent-no">{NO[c.id]}</span>
                {c.title}
              </h2>
              {c.missing && <span className="badge warn">{t.missingCard}</span>}
            </header>
            <p className="headline">{c.headline}</p>
            {c.comment && <p className="comment">{c.comment}</p>}
            {c.placeholderWarning && <p className="ph-warning">{c.placeholderWarning}</p>}
            <div className="card-foot">
              {c.details.length > 0 && (
                <button className="link" onClick={() => setOpen(c)}>
                  {t.viewDetails} ({c.details.length}) →
                </button>
              )}
              <a className="src-link" href={`#/data/${SOURCE_SECTION[c.id] ?? 'files'}`}>
                {t.dataSources}
              </a>
            </div>
          </article>
        ))}
      </div>

      {open && (
        <div className="drawer-backdrop" onClick={() => setOpen(null)}>
          <aside className="drawer" role="dialog" aria-label={open.title} onClick={(e) => e.stopPropagation()}>
            <header>
              <h2>{open.title}</h2>
              <button className="ghost" onClick={() => setOpen(null)}>
                {t.close} ✕
              </button>
            </header>
            <p className="headline">{open.headline}</p>
            {open.placeholderWarning && <p className="ph-warning">{open.placeholderWarning}</p>}
            <ul className="details">
              {open.details.map((d, i) => (
                <li key={i} className={d.placeholder ? 'ph' : ''}>
                  <div className="row">
                    <span className="label">{d.label}</span>
                    <span className="value">
                      {fmtValue(d.value, lang, t)}
                      {d.unit && d.value !== null ? ` ${d.unit}` : ''}
                      {d.placeholder && <span className="badge warn">{t.placeholder}</span>}
                    </span>
                  </div>
                  {typeof d.value === 'number' || d.source ? (
                    <div className="src">
                      {t.source}: {d.source ?? t.noSource}
                      {d.asOf ? ` · ${t.asOf} ${d.asOf}` : ''}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
            <p>
              <a className="src-link" href={`#/data/${SOURCE_SECTION[open.id] ?? 'files'}`} onClick={() => setOpen(null)}>
                {t.dataSources} →
              </a>
            </p>
            <p className="disclaimer">{open.disclaimer}</p>
          </aside>
        </div>
      )}
    </>
  );
}
