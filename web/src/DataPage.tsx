import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, type Lang } from './api';
import type { Strings } from './App';
import { fmtNum, isPlaceholder } from './format';
import { SourceTag } from './SourceTag';
import { describeSource } from './sources';

type S<T = number> = { value: T; source: string; asOf: string; sourceUrl?: string | null };
type Avatar = {
  name: string;
  description: string;
  monthlyNetSalary: S;
  salaryDay: S;
  openingBalance: S;
  fixedCosts: { id: string; name: string; amount: S; dueDay: S }[];
  variablePlan: { category: string; name: string; plan: S }[];
};
type Tx = { id: string; date: string; description: string; category: string; direction: 'in' | 'out'; amount: S; priceSource: string };
type Statement = {
  source: string;
  asOf: string;
  seed: number;
  period: { from: string; to: string };
  months: { month: string; profile: 'expensive' | 'cheap' | 'normal'; note: string }[];
  transactions: Tx[];
};
type PriceItem = { name: string; unit: string; price: S };
type Prices = { note: string; products: Record<string, PriceItem>; services: Record<string, PriceItem> };
type Fx = { note: string; USD: S; EUR: S };
type Fee = S<number | null>;
type Broker = {
  id: string;
  name: string;
  type: string;
  regulator: string;
  feeStatus: 'published' | 'max_only' | 'not_offered';
  feeNote: string;
  tariff: { title: string; url: string; validFrom: string };
  licensedInSerbia: S<boolean>;
  investorProtectionFund: S<boolean | null>;
  offersShareTrading: S<boolean>;
  commission: { percent: Fee; minimum: Fee; currency: string; freeUpToMonthlyTurnover?: Fee };
  maxCommission?: { percent: Fee; minimum: Fee; currency: string };
  custodyAnnualPct: Fee & { plusVat?: boolean };
  maxCustodyPct?: Fee;
  fxConversionPct: Fee;
};
type Portfolio = { positions: { symbol: string; demo: boolean; qty: S; buyPrice: S; buyDate: string }[] };
type Meta = { fetchedOn: string; asOf: string; ok: string[] };
type Series = { symbol: string; source: string; bars: { date: string; close: number }[] };

type Bundle = { avatar: Avatar; statement: Statement; prices: Prices; fx: Fx; brokers: { brokers: Broker[] }; portfolio: Portfolio; meta: Meta | null; market: Series[] };

const GITHUB = 'https://github.com/najkela/kasica/blob/main/data/';
const VAR_CATS = ['food', 'gym', 'comfort', 'entertainment', 'transport'];
const CAT_LABEL: Record<string, { sr: string; en: string }> = {
  food: { sr: 'Hrana i suplementi', en: 'Food & supplements' },
  gym: { sr: 'Teretana', en: 'Gym' },
  comfort: { sr: 'Komfor', en: 'Comfort' },
  entertainment: { sr: 'Zabava', en: 'Entertainment' },
  transport: { sr: 'Prevoz', en: 'Transport' },
  fixed: { sr: 'Fiksni troškovi', en: 'Fixed costs' },
  income: { sr: 'Prihodi', en: 'Income' },
};

type Kind = 'synthetic' | 'public' | 'client' | 'generated';

function Kinds({ kinds, t }: { kinds: Kind[]; t: Strings }) {
  return (
    <>
      {kinds.map((k) => (
        <span key={k} className={`badge kind-${k}`}>
          {t.data.kinds[k]}
        </span>
      ))}
    </>
  );
}

function Src({ s, t, lang }: { s: { source: string; asOf: string; sourceUrl?: string | null }; t: Strings; lang: Lang }) {
  return <SourceTag source={s.source} asOf={s.asOf} url={s.sourceUrl} lang={lang} t={t} />;
}

function Val({ s, lang, t, unit, digits = 2 }: { s: S<number | boolean | null>; lang: Lang; t: Strings; unit?: string; digits?: number }) {
  const v = s.value;
  const text = typeof v === 'number' ? fmtNum(v, lang, digits) : v === null ? t.data.unknown : v ? t.data.yes : t.data.no;
  return (
    <span className="num">
      {text}
      {unit && typeof v === 'number' ? ` ${unit}` : ''}
      {isPlaceholder(s.source) && <span className="badge">{t.placeholder}</span>}
    </span>
  );
}

function Section({ id, title, kinds, file, t, children }: { id: string; title: string; kinds: Kind[]; file?: string; t: Strings; children: ReactNode }) {
  return (
    <section className="panel data-section" id={`data-${id}`}>
      <header className="data-head">
        <h2>
          {title} <Kinds kinds={kinds} t={t} />
        </h2>
        {file && (
          <span className="small">
            <a href={`/data/${file}`} target="_blank" rel="noreferrer">
              {file} ({t.data.raw})
            </a>
          </span>
        )}
      </header>
      {children}
    </section>
  );
}

export function DataPage({ t, lang, section }: { t: Strings; lang: Lang; section?: string }) {
  const [d, setD] = useState<Bundle | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [month, setMonth] = useState('all');

  useEffect(() => {
    (async () => {
      const [avatar, statement, prices, fx, brokers, portfolio, meta] = await Promise.all([
        api.dataFile<Avatar>('avatar.json'),
        api.dataFile<Statement>('statement.json'),
        api.dataFile<Prices>('prices.json'),
        api.dataFile<Fx>('fx.json'),
        api.dataFile<{ brokers: Broker[] }>('brokers.json'),
        api.dataFile<Portfolio>('portfolio.json'),
        api.dataFile<Meta>('market-snapshot/_meta.json').catch(() => null),
      ]);
      const market = meta ? await Promise.all(meta.ok.map((s) => api.dataFile<Series>(`market-snapshot/${s}.json`))) : [];
      setD({ avatar, statement, prices, fx, brokers, portfolio, meta, market });
    })().catch((e) => setErr(String(e)));
  }, []);

  useEffect(() => {
    if (!d || !section) return;
    document.getElementById(`data-${section}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [d, section]);

  const pivot = useMemo(() => {
    if (!d) return null;
    const months = d.statement.months.map((m) => m.month);
    const sum: Record<string, Record<string, number>> = {};
    for (const tx of d.statement.transactions) {
      const m = tx.date.slice(0, 7);
      sum[tx.category] ??= {};
      sum[tx.category]![m] = (sum[tx.category]![m] ?? 0) + tx.amount.value;
    }
    const variable = Object.fromEntries(months.map((m) => [m, VAR_CATS.reduce((a, c) => a + (sum[c]?.[m] ?? 0), 0)]));
    return { months, sum, variable };
  }, [d]);

  if (err)
    return (
      <div className="alert">
        {t.error}: {err}
      </div>
    );
  if (!d || !pivot) return <div className="empty">{t.data.loading}</div>;

  const cat = (c: string) => CAT_LABEL[c]?.[lang] ?? c;
  const plan = (c: string) => d.avatar.variablePlan.find((p) => p.category === c)?.plan;
  const txs = d.statement.transactions.filter((x) => month === 'all' || x.date.startsWith(month));
  const files: { id: string; file: string; kinds: Kind[]; desc: string }[] = [
    { id: 'avatar', file: 'avatar.json', kinds: ['synthetic'], desc: t.data.fileDesc.avatar },
    { id: 'statement', file: 'statement.json', kinds: ['synthetic'], desc: t.data.fileDesc.statement },
    { id: 'prices', file: 'prices.json', kinds: ['synthetic'], desc: t.data.fileDesc.prices },
    { id: 'fx', file: 'fx.json', kinds: ['public'], desc: t.data.fileDesc.fx },
    { id: 'brokers', file: 'brokers.json', kinds: ['public'], desc: t.data.fileDesc.brokers },
    { id: 'portfolio', file: 'portfolio.json', kinds: ['client'], desc: t.data.fileDesc.portfolio },
    { id: 'market', file: 'market-snapshot/', kinds: [(d.market.some((s) => isPlaceholder(s.source)) ? 'generated' : 'public')], desc: t.data.fileDesc.market },
  ];

  return (
    <div className="data-page">
      <section className="panel data-intro" id="data-files">
        <h1>{t.data.title}</h1>
        <p>{t.data.intro}</p>
        <div className="legend">
          {(['synthetic', 'public', 'client'] as const).map((k) => (
            <span key={k}>
              <span className={`badge kind-${k}`}>{t.data.kinds[k]}</span> <span className="muted small">{t.data.kindHelp[k]}</span>
            </span>
          ))}
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.data.file}</th>
                <th>{t.data.content}</th>
                <th>{t.data.kind}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {files.map((f) => (
                <tr key={f.id}>
                  <td>
                    <a href={`#/data/${f.id}`} className="mono">
                      data/{f.file}
                    </a>
                  </td>
                  <td>{f.desc}</td>
                  <td>
                    <Kinds kinds={f.kinds} t={t} />
                  </td>
                  <td className="nowrap small">
                    <a href={f.id === 'market' ? '/data/market-snapshot/_meta.json' : `/data/${f.file}`} target="_blank" rel="noreferrer">
                      {t.data.raw}
                    </a>
                    {' · '}
                    <a href={`${GITHUB}${f.file}`} target="_blank" rel="noreferrer">
                      {t.data.github}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small">
          <a href={`${GITHUB}README.md`} target="_blank" rel="noreferrer">
            {t.data.docs}
          </a>
        </p>
      </section>

      <Section id="statement" title={t.data.statementTitle} kinds={['synthetic']} file="statement.json" t={t}>
        <p className="muted small">
          {t.data.statementNote.replace('{seed}', String(d.statement.seed))} · {d.statement.period.from} → {d.statement.period.to}
        </p>
        <div className="table-wrap">
          <table className="num-table">
            <thead>
              <tr>
                <th>{t.data.category}</th>
                <th>{t.data.plan}</th>
                {d.statement.months.map((m) => (
                  <th key={m.month}>
                    {m.month}
                    <span className="th-sub">{t.data.profile[m.profile]}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {VAR_CATS.map((c) => (
                <tr key={c}>
                  <td>{cat(c)}</td>
                  <td>{plan(c) ? fmtNum(plan(c)!.value, lang, 0) : '—'}</td>
                  {pivot.months.map((m) => {
                    const v = pivot.sum[c]?.[m] ?? 0;
                    const p = plan(c)?.value;
                    return (
                      <td key={m} className={p && v > p ? 'over' : ''}>
                        {fmtNum(v, lang, 0)}
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr className="total">
                <td>{t.data.variableTotal}</td>
                <td>{fmtNum(d.avatar.variablePlan.reduce((a, p) => a + p.plan.value, 0), lang, 0)}</td>
                {pivot.months.map((m) => (
                  <td key={m}>{fmtNum(pivot.variable[m] ?? 0, lang, 0)}</td>
                ))}
              </tr>
              <tr>
                <td>{t.data.fixed}</td>
                <td>{fmtNum(d.avatar.fixedCosts.reduce((a, f) => a + f.amount.value, 0), lang, 0)}</td>
                {pivot.months.map((m) => (
                  <td key={m}>{fmtNum(pivot.sum.fixed?.[m] ?? 0, lang, 0)}</td>
                ))}
              </tr>
              <tr>
                <td>{t.data.income}</td>
                <td>—</td>
                {pivot.months.map((m) => (
                  <td key={m}>{fmtNum(pivot.sum.income?.[m] ?? 0, lang, 0)}</td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>

        <div className="tx-head">
          <h3>
            {t.data.transactions} ({txs.length})
          </h3>
          <select value={month} onChange={(e) => setMonth(e.target.value)} aria-label={t.data.transactions}>
            <option value="all">{t.data.allMonths}</option>
            {pivot.months.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
        <div className="table-wrap tx-wrap">
          <table className="tx-table">
            <thead>
              <tr>
                <th>{t.date}</th>
                <th>{t.data.description}</th>
                <th>{t.data.category}</th>
                <th className="r">{t.data.amount} (RSD)</th>
                <th>{t.data.priceSource}</th>
              </tr>
            </thead>
            <tbody>
              {txs.map((x) => (
                <tr key={x.id}>
                  <td className="nowrap">{x.date}</td>
                  <td>{x.description}</td>
                  <td>{cat(x.category)}</td>
                  <td className={`r num ${x.direction === 'in' ? 'in' : ''}`}>
                    {x.direction === 'in' ? '+' : '−'}
                    {fmtNum(x.amount.value, lang, 0)}
                  </td>
                  <td className="src" title={x.priceSource}>
                    {describeSource(x.priceSource, undefined, lang).short}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="avatar" title={`${t.data.avatarTitle}: ${d.avatar.name}`} kinds={['synthetic']} file="avatar.json" t={t}>
        <p className="muted small">{d.avatar.description}</p>
        <div className="table-wrap">
          <table>
            <tbody>
              <tr>
                <td>{t.data.salary}</td>
                <td className="r">
                  <Val s={d.avatar.monthlyNetSalary} lang={lang} t={t} unit="RSD" />
                </td>
                <td>
                  <Src s={d.avatar.monthlyNetSalary} t={t} lang={lang} />
                </td>
              </tr>
              {d.avatar.fixedCosts.map((f) => (
                <tr key={f.id}>
                  <td>
                    {t.data.fixedCosts}: {f.name}{' '}
                    <span className="muted small">
                      ({t.data.dueDay} {f.dueDay.value}.)
                    </span>
                  </td>
                  <td className="r">
                    <Val s={f.amount} lang={lang} t={t} unit="RSD" />
                  </td>
                  <td>
                    <Src s={f.amount} t={t} lang={lang} />
                  </td>
                </tr>
              ))}
              {d.avatar.variablePlan.map((p) => (
                <tr key={p.category}>
                  <td>
                    {t.data.plan}: {p.name}
                  </td>
                  <td className="r">
                    <Val s={p.plan} lang={lang} t={t} unit="RSD" />
                  </td>
                  <td>
                    <Src s={p.plan} t={t} lang={lang} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="prices" title={t.data.pricesTitle} kinds={['synthetic']} file="prices.json" t={t}>
        <p className="muted small">{d.prices.note}</p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th />
                <th>{t.data.unit}</th>
                <th className="r">RSD</th>
                <th>{t.source}</th>
              </tr>
            </thead>
            <tbody>
              {(['products', 'services'] as const).map((group) => (
                <Fragment key={group}>
                  <tr className="group">
                    <td colSpan={4}>{t.data[group]}</td>
                  </tr>
                  {Object.entries(d.prices[group]).map(([id, p]) => (
                    <tr key={id}>
                      <td>{p.name}</td>
                      <td>{p.unit}</td>
                      <td className="r">
                        <Val s={p.price} lang={lang} t={t} />
                      </td>
                      <td>
                        <Src s={p.price} t={t} lang={lang} />
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="fx" title={t.data.fxTitle} kinds={['public']} file="fx.json" t={t}>
        <p className="muted small">{d.fx.note}</p>
        <div className="table-wrap">
          <table>
            <tbody>
              {(['USD', 'EUR'] as const).map((c) => (
                <tr key={c}>
                  <td>1 {c}</td>
                  <td className="r">
                    <Val s={d.fx[c]} lang={lang} t={t} unit="RSD" digits={4} />
                  </td>
                  <td>
                    <Src s={d.fx[c]} t={t} lang={lang} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="brokers" title={t.data.brokersTitle} kinds={['public']} file="brokers.json" t={t}>
        <div className="broker-grid">
          {d.brokers.brokers.map((b) => (
            <article key={b.id} className="broker">
              <h3>{b.name}</h3>
              <p className="muted small">
                {b.type} · {b.regulator}
              </p>
              <dl>
                <dt>{t.data.licensed}</dt>
                <dd>
                  <Val s={b.licensedInSerbia} lang={lang} t={t} />
                  <Src s={b.licensedInSerbia} t={t} lang={lang} />
                </dd>
                <dt>{t.data.fund}</dt>
                <dd>
                  <Val s={b.investorProtectionFund} lang={lang} t={t} />
                  <Src s={b.investorProtectionFund} t={t} lang={lang} />
                </dd>
                <dt>{t.data.shareTrading}</dt>
                <dd>
                  <Val s={b.offersShareTrading} lang={lang} t={t} />
                  <Src s={b.offersShareTrading} t={t} lang={lang} />
                </dd>
                <dt>{t.data.commission}</dt>
                <dd>
                  {b.feeStatus === 'published' ? (
                    <>
                      {b.commission.freeUpToMonthlyTurnover && (
                        <>
                          0 % {t.data.freeTurnover} <Val s={b.commission.freeUpToMonthlyTurnover} lang={lang} t={t} unit={b.commission.currency} />;{' '}
                        </>
                      )}
                      <Val s={b.commission.percent} lang={lang} t={t} unit="%" /> · {t.data.minimum}{' '}
                      <Val s={b.commission.minimum} lang={lang} t={t} unit={b.commission.currency} />
                      <Src s={b.commission.percent} t={t} lang={lang} />
                    </>
                  ) : b.maxCommission ? (
                    <>
                      {t.data.unknown}. {t.data.maxOnly}: {t.data.upTo} <Val s={b.maxCommission.percent} lang={lang} t={t} unit="%" /> · {t.data.minimum}{' '}
                      <Val s={b.maxCommission.minimum} lang={lang} t={t} unit={b.maxCommission.currency} />
                      <Src s={b.maxCommission.percent} t={t} lang={lang} />
                    </>
                  ) : (
                    <>
                      <Val s={b.commission.percent} lang={lang} t={t} />
                      <Src s={b.commission.percent} t={t} lang={lang} />
                    </>
                  )}
                </dd>
                <dt>{t.data.custody}</dt>
                <dd>
                  <Val s={b.custodyAnnualPct} lang={lang} t={t} unit="%" />
                  {b.custodyAnnualPct.plusVat && ` ${t.data.plusVat}`}
                  {b.maxCustodyPct && (
                    <>
                      {' '}
                      ({t.data.maxOnly.toLowerCase()}: {t.data.upTo} <Val s={b.maxCustodyPct} lang={lang} t={t} unit="%" />)
                    </>
                  )}
                  <Src s={b.custodyAnnualPct} t={t} lang={lang} />
                </dd>
                <dt>{t.data.fxFee}</dt>
                <dd>
                  <Val s={b.fxConversionPct} lang={lang} t={t} unit="%" />
                  <Src s={b.fxConversionPct} t={t} lang={lang} />
                </dd>
                <dt>{t.data.tariff}</dt>
                <dd>
                  <a href={b.tariff.url} target="_blank" rel="noreferrer">
                    {b.tariff.title}
                  </a>{' '}
                  <span className="muted small">
                    ({t.data.validFrom} {b.tariff.validFrom})
                  </span>
                  <span className="src">{b.feeNote}</span>
                </dd>
              </dl>
            </article>
          ))}
        </div>
      </Section>

      <Section id="portfolio" title={t.data.portfolioTitle} kinds={['client']} file="portfolio.json" t={t}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.symbol}</th>
                <th className="r">{t.qty}</th>
                <th className="r">{t.data.buyPrice} (USD)</th>
                <th>{t.date}</th>
                <th>{t.source}</th>
              </tr>
            </thead>
            <tbody>
              {d.portfolio.positions.map((p, i) => (
                <tr key={i}>
                  <td>
                    <b>{p.symbol}</b> {p.demo && <span className="badge">{t.demo}</span>}
                  </td>
                  <td className="r">{fmtNum(p.qty.value, lang)}</td>
                  <td className="r">{fmtNum(p.buyPrice.value, lang)}</td>
                  <td>{p.buyDate}</td>
                  <td>
                    <Src s={p.buyPrice} t={t} lang={lang} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="market" title={t.data.marketTitle} kinds={[(d.market.some((s) => isPlaceholder(s.source)) ? 'generated' : 'public')]} file="market-snapshot/_meta.json" t={t}>
        <p className="muted small">{t.data.marketNote.replace('{date}', d.meta?.fetchedOn ?? '—')}</p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.symbol}</th>
                <th className="r">{t.data.bars}</th>
                <th>{t.data.from}</th>
                <th>{t.data.to}</th>
                <th className="r">{t.data.lastClose} (USD)</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {d.market.map((s) => (
                <tr key={s.symbol}>
                  <td>
                    <b>{s.symbol}</b>
                  </td>
                  <td className="r">{s.bars.length}</td>
                  <td>{s.bars[0]?.date}</td>
                  <td>{s.bars.at(-1)?.date}</td>
                  <td className="r">{fmtNum(s.bars.at(-1)?.close ?? 0, lang)}</td>
                  <td className="small nowrap">
                    <a href={`/data/market-snapshot/${s.symbol}.json`} target="_blank" rel="noreferrer">
                      {t.data.raw}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {d.market[0] && <SourceTag source={d.market[0].source} asOf={d.meta?.fetchedOn} lang={lang} t={t} />}
      </Section>
    </div>
  );
}
