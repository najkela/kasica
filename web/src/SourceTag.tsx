import type { Lang } from './api';
import type { Strings } from './App';
import { describeSource } from './sources';

/** "Source: Raiffeisen tariff · 14.07.2026." — click to see the full derivation (formula and every root source). */
export function SourceTag({ source, asOf, url, lang, t }: { source?: string; asOf?: string; url?: string | null; lang: Lang; t: Strings }) {
  if (!source) return <span className="src">{t.noSource}</span>;
  const v = describeSource(source, asOf, lang);
  return (
    <details className="src src-tag">
      <summary>
        {v.short}
        {v.date ? ` · ${v.date}` : ''}
      </summary>
      <div className="src-full">
        {v.formula && (
          <div>
            <span className="src-k">{t.sourceFormula}:</span> <code>{v.formula}</code>
          </div>
        )}
        <div className="src-k">{t.sourceData}:</div>
        <ul>
          {v.roots.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
        {url && (
          <a href={url} target="_blank" rel="noreferrer">
            {new URL(url).hostname}
          </a>
        )}
      </div>
    </details>
  );
}
