import { useEffect, useState, type FormEvent } from 'react';
import { api, type PortfolioEntry } from './api';
import type { Strings } from './App';

export function Purchase({ t }: { t: Strings }) {
  const [symbols, setSymbols] = useState<string[]>([]);
  const [positions, setPositions] = useState<PortfolioEntry[]>([]);
  const [form, setForm] = useState({ symbol: 'KO', qty: '1', price: '', date: new Date().toISOString().slice(0, 10) });
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    api
      .portfolio()
      .then((r) => {
        setSymbols(r.symbols);
        setPositions(r.positions);
      })
      .catch(() => undefined);
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await api.addPurchase({ symbol: form.symbol, qty: Number(form.qty), price: Number(form.price), date: form.date });
      setPositions(r.positions);
      setMsg(t.added);
    } catch {
      setMsg(t.invalid);
    }
  };

  return (
    <section className="panel">
      <h2>{t.purchase}</h2>
      <form className="purchase" onSubmit={submit}>
        <label>
          {t.symbol}
          <select value={form.symbol} onChange={(e) => setForm({ ...form, symbol: e.target.value })}>
            {symbols.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          {t.qty}
          <input type="number" min="0" step="any" value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} required />
        </label>
        <label>
          {t.price}
          <input type="number" min="0" step="any" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} required />
        </label>
        <label>
          {t.date}
          <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} required />
        </label>
        <button className="primary">{t.add}</button>
      </form>
      {msg && <p className="muted small">{msg}</p>}
      <h3>{t.positions}</h3>
      <ul className="positions">
        {positions.map((p, i) => (
          <li key={i}>
            <b>{p.symbol}</b> × {p.qty.value} @ {p.buyPrice.value} USD <span className="muted">({p.buyDate})</span>
            {p.demo && <span className="badge">{t.demo}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
