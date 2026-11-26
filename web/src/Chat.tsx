import { useState, type FormEvent } from 'react';
import { api, type Lang } from './api';
import type { Strings } from './App';

type Msg = { who: 'you' | 'kasica'; text: string; by?: string[] };

export function Chat({ t }: { t: Strings; lang: Lang }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const question = q.trim();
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

  return (
    <section className="panel">
      <h2>{t.chat}</h2>
      <div className="chat">
        {msgs.length === 0 && !busy && <p className="muted small">{t.chatEmpty}</p>}
        {msgs.map((m, i) => (
          <div key={i} className={`msg ${m.who}`}>
            <p>{m.text}</p>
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
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.chatPlaceholder} maxLength={500} />
        <button className="primary" disabled={busy || !q.trim()}>
          {t.send}
        </button>
      </form>
    </section>
  );
}
