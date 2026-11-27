import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { api, type Lang } from './api';
import type { Strings } from './App';

type Msg = { who: 'you' | 'kasica'; text: string; by?: string[] };

export function Chat({ t, suggestions }: { t: Strings; lang: Lang; suggestions?: string[] }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);

  // Grow with the text up to a maximum height, then scroll.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
    el.style.overflowY = el.scrollHeight > 180 ? 'auto' : 'hidden';
  }, [q]);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: 'smooth' });
  }, [msgs, busy]);

  const send = async (e?: FormEvent, preset?: string) => {
    e?.preventDefault();
    const question = (preset ?? q).trim();
    if (!question || busy) return;
    setQ('');
    setMsgs((m) => [...m, { who: 'you', text: question }]);
    setBusy(true);
    try {
      const r = await api.chat(question);
      setMsgs((m) => [...m, { who: 'kasica', text: r.answer, by: r.claimedBy }]);
    } catch (err) {
      setMsgs((m) => [...m, { who: 'kasica', text: `${t.error}: ${String(err)}` }]);
    } finally {
      setBusy(false);
    }
  };

  // Enter sends, Shift+Enter adds a new line (not while an IME composition is open).
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <section className="panel">
      <h2>{t.chat}</h2>
      <div className="chat" ref={list} aria-live="polite">
        {msgs.length === 0 && !busy && <p className="muted small">{t.chatEmpty}</p>}
        {msgs.map((m, i) => (
          <div key={i} className={`msg ${m.who}`}>
            {m.text.split('\n\n').map((part, j) => (
              <p key={j} className={j > 0 ? 'msg-disclaimer' : undefined}>
                {part}
              </p>
            ))}
            {m.by && m.by.length > 0 && (
              <span className="muted small">
                {t.answeredBy}: {m.by.map((k) => t.agents[k as keyof Strings['agents']] ?? k).join(', ')} → Kasica
              </span>
            )}
          </div>
        ))}
        {busy && <p className="muted small">{t.thinking}</p>}
      </div>
      <form onSubmit={send} className="chat-form">
        <textarea
          ref={box}
          rows={1}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKey}
          placeholder={t.chatPlaceholder}
          maxLength={500}
          aria-label={t.chat}
        />
        <button className="primary" disabled={busy || !q.trim()}>
          {t.send}
        </button>
      </form>
      <p className="muted small chat-hint">{t.chatHint}</p>
      {suggestions && suggestions.length > 0 && (
        <div className="chat-suggestions">
          <span className="muted small">{t.replay.questions}</span>
          {suggestions.map((s) => (
            <button key={s} type="button" className="chip-btn" disabled={busy} onClick={() => void send(undefined, s)}>
              {s}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
