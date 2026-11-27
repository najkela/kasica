# Kasica — five AI agents for your personal finances, on Mozaik

**Kasica** ("piggy bank" in Serbian) is a personal-finance assistant for an ordinary person in Serbia who earns and
spends in dinars and wants to start investing carefully. One press of **Izveštaj / Report** and four specialist AI
agents work **at the same time** on one shared state: one checks the budget, one scans 12 US stocks with the team's
own *Kasica indicator*, one compares four brokers, one values the portfolio. They check each other's findings, and a
fifth, main agent turns everything into five short cards and answers questions in chat. Every number on screen comes
from code, shows its source and date, and the app never trades or moves money.

Built for the **JigJoy Black Friday AI Hackathon** (finance track) on the [Mozaik](https://docs.jigjoy.ai) runtime
(`@mozaik-ai/core`), with DeepSeek as the model.

![Kasica: free capital, the five-lane agent timeline and the report cards](docs/screenshot.png)

> **Not financial advice.** Kasica only reports, using synthetic and public data. It never places orders or moves
> money. / **Ovo nije finansijski savet.**

## Quick start — no keys needed

Requires **Node.js 22.12 or newer** (tested on Node 26) and npm.

```bash
npm ci
npm run demo:mock   # CLI: 5 report cards, an agent activity chart and the event timeline (about 2 s, offline)
npm run dev         # web app at http://localhost:5174 (mock mode, hot reload)
```

or, for the production build of the web app:

```bash
npm run build && npm start   # http://localhost:5174
```

**Mock mode is the default everywhere.** A scripted inference runner (an implementation of Mozaik's
`InferenceRunner`) returns the same tool calls a model would make, with small random delays, so the full
multi-agent flow — concurrency, cross-checks, source check, chat — runs offline, deterministically and for free.

In the web app: press **Izveštaj** and watch the activity timeline, open **Vidi detalje** on any card to see each
number with its source, switch language (sr/en) and the two currencies (living costs / investments: RSD, USD, EUR),
ask Kasica a question, add a purchase, and open **Podaci i izvori / Data & sources** to inspect all input data.

## Live mode (DeepSeek, optional)

```bash
cp .env.example .env
# OPENAI_API_KEY=<your DeepSeek key>
# OPENAI_BASE_URL=https://api.deepseek.com
npm run demo:live           # one live report + one chat question; prints token usage and a rough cost
npm run demo:live -- --ask="Koji broker je najjeftiniji za 300 USD?" --ask="A koliko kod drugog?"   # your own questions, in order
npm start -- --mode=live    # web app against DeepSeek
```

- Models: `deepseek-v4-flash` for agents 1–4, `deepseek-v4-pro` for agent 5, through Mozaik's OpenAI-compatible
  `OpenAIChatCompletions` endpoint.
- Cost guards: `MAX_LLM_CALLS` (default 60 per process; the next call is refused and the agent reports an error
  instead of crashing), `demo:live` refuses a 6th run on the same day, and the server goes live only with the explicit
  `--mode=live` flag. One live report + one chat question ≈ 37 calls, ~110k input / ~7k output tokens (≈ $0.05); a report + five
  questions ≈ 56 calls, ~181k / ~12k tokens (≈ $0.08).
- **Market data (optional):** `ALPHAVANTAGE_API_KEY` in `.env`, then `npm run fetch:market`. It is the only code that
  calls Alpha Vantage (free tier: 25 requests/day). It waits 13 s between calls, writes `data/market-snapshot/` and
  refuses to run twice on the same day. The committed snapshot already works; you do not need a key.

## What the five cards say

| # | Card | Agent | Example headline (mock run) |
|---|------|-------|------------------|
| 1 | Budget | Budget & savings | "You have 113,750 RSD of free capital left; you overspent on: Entertainment (+31.8%) — adjust your plan." |
| 2 | Opportunities | Investment opportunities | "KO shows green on the Kasica indicator — check whether it interests you. Data analysis, not investment advice." |
| 3 | Broker | Brokers & risk | "KO (price 95.88 USD): the cheapest is XTB — 0.48 USD (0.5%), but XTB is not licensed in Serbia. The cheapest broker licensed in Serbia with a verified tariff is Raiffeisen banka a.d. Beograd: 10.96 USD (11.43%, commission only — FX conversion not published)." |
| 4 | Portfolio | Portfolio | "Your investments are up 29.18% and 675.64 USD." |
| 5 | Kasica | Main agent & judge | "This is your report — how can I help?" |

## Architecture

All five agents, the client and an observer are Mozaik participants in one runtime (`defineRuntime`). There is no
central scheduler: each participant reacts to events through its own `SituationSpecification`.

```mermaid
flowchart LR
  C([Client]) -- report.requested --> BUS{{Mozaik event bus}}
  BUS --> A1[Agent 1<br/>Budget & savings]
  BUS --> A2[Agent 2<br/>Opportunities<br/>Kasica indicator]
  BUS --> A3[Agent 3<br/>Brokers & risk]
  BUS --> A4[Agent 4<br/>Portfolio]
  A1 -- budget.ready --> J
  A2 -- candidates.ready --> J
  A3 -- brokers.ready --> J
  A4 -- portfolio.ready --> J[Agent 5<br/>Kasica: judge & chat]
  A1 -. "budget.ready → resize" .-> A2
  A2 -. "candidates.ready → check" .-> A1
  A2 -. "candidates.ready → check" .-> A3
  A1 -. candidate.rejected .-> J
  A3 -. candidate.rejected .-> J
  J -- report.ready --> C
  BUS --> O[(Observer<br/>logs/events-*.jsonl<br/>timeline · SSE)]
```

### Shared state

All agents read and write one `AppState` (a Mozaik `RuntimeState`): settings (language, living and investment
currency), FX rates, `budget`, `candidates`, `brokerAnalysis`, `candidateCosts`, `portfolio`, the cross-check
verdicts, the facts each tool returned (used by the number check), the final `report`, and a `timeline` with every
agent's start and finish. Agents 1–4 hand in their results through submit tools (`submit_budget`,
`submit_candidates`, `submit_brokers`, `submit_portfolio`): the tool writes the code-computed numbers into the state
and publishes the matching `*.ready` event. The model only adds text.

### Checks between agents

- **Budget → Opportunities.** Agent 2 starts without knowing the budget (default 500 USD positions). When
  `budget.ready` arrives, it resizes every position to its share of 50% of the projected free capital and re-publishes
  `candidates.ready` with a new version number.
- **Opportunities → Budget.** On every `candidates.ready`, agent 1 rejects a candidate whose position is larger than
  the free capital allotted to it → `candidate.rejected { by: "budget", reason, version }`.
- **Opportunities → Brokers.** Agent 3 finds the cheapest broker for each sized candidate and rejects it if even that
  costs more than 3% of the position → `candidate.rejected { by: "brokers", … }`.
- **Judge.** Agent 5 keeps only the verdicts for the latest candidate version, marks those candidates rejected, and
  only then builds the cards. The web timeline shows each rejection as a red ✕ on the lane of the agent that made it.

## How the agents run concurrently

- On `report.requested`, each specialist's situation handler calls Mozaik's `runLoop(...)` **fire-and-forget**: it
  never awaits the loop or `sendMessage`, and no agent waits for another. The four loops run side by side; the order
  in which they finish is whatever the models take.
- Agent 5 reacts to the four `*.ready` events. It starts its own loop only when all four are in (candidates only
  once they are sized for the budget), with a timeout that names the missing agent and an early stop if an agent
  publishes `agent.error`.
- Cross-checks are event reactions too: a `candidates.ready` triggers agents 1 and 3 in parallel, a `budget.ready`
  triggers agent 2's resize. Nothing is a sequential pipeline.
- **Proof.** `test/concurrency.test.ts` records start and finish times and asserts that all four specialists start
  before any of them finishes, and that agent 5 starts only after the last `*.ready`. The CLI prints a Gantt chart and
  the web app draws a live five-lane timeline (one lane per agent, the judge's "waits for all 4" segment, the "all 4
  ready" line, and rejection markers).
- Typical live timing with DeepSeek: all four specialists start within 3 ms; they finish at 2.5 s, 4.4 s, 7.9 s and
  10.3 s; the judge runs from 10.3 s to 16.6 s.

### Chat

A question is published as `question.asked`. Each specialist decides from its own domain specification (Serbian and
English keywords) whether the question is its business, claims it (`question.claimed`) and answers with its own tools
(`answer.partial`). Agent 5 waits for the agents that claimed it and writes the reply (`answer.ready`). There is no
routing switch; adding an agent adds a domain.

- **Useful answers.** 5–10 sentences: the direct answer, the numbers with a comparison (plan, previous month, other
  brokers or stocks), what it means for the client, and one suggested next question. No investment advice; every
  number still goes through the number check.
- **Memory.** Kasica sees the last three questions and answers and the latest report. A follow-up with no domain word
  ("A koliko kod drugog?", "What about the other one?") goes to the agents that answered the previous question, and
  the amount from that question is reused.
- **Latin, Cyrillic, English.** A Cyrillic question is transliterated (including љ, њ, џ, ђ, ћ, ч, ш, ж) before the
  agents look at it, and the answer comes back in Cyrillic; broker names, tickers and currency codes stay in Latin.
  An English question gets an English answer.
- **Anything else** ("Kakvo je vreme sutra?") gets a short explanation of what Kasica can do, with example questions.

## Care with financial data

- **Numbers come from code.** Every number shown is a `Sourced<T> = { value, source, asOf }` computed by a tool.
  Derived values carry a source such as `Kasica calc: <formula>; data: <root sources>`, so every derived number
  names the data it came from.
- **Models only interpret.** The submit tools take numbers from code and only text from the model.
- **Source check (agent 5).** Any detail line with a number and no source is removed and logged. Every sentence a
  model writes (advice, reasoning, comments, chat answers) is scanned: each number in it must be a number a tool
  returned in that report or question (or a rounding of one); otherwise the sentence is removed and the removal is
  shown on the report. In the first live run this caught the judge writing "85.88 USD" for a 95.88 USD price.
- **Real sources, or clearly synthetic.** The client and his costs are synthetic and labelled „sintetički podaci”.
  The exchange rate is the NBS middle rate of 26.11.2026; broker fees come from each firm's published tariff, with
  the document, link and date next to every number. A fee the tariff does not publish is `null` and shown as
  „nije objavljeno / not published” — never 0 and never an estimate — and only firms that publish their share-buying
  fees get a computed cost.
- **Licence first.** If the cheapest broker is not licensed in Serbia, the broker card says so in its headline and
  names the cheapest licensed broker with a verified tariff.
- **Everything is inspectable.** All input data is committed in [`data/`](data/) and described in
  **[`data/README.md`](data/README.md)**. The app's **Data & sources** page shows the synthetic statement by month and
  category, every transaction with its price source, unit prices, fixed costs and plan, FX rates, broker fees, the
  portfolio and the market snapshot, each labelled *synthetic*, *public* or *client input*, with a link
  to the raw JSON. Each report card links to the data behind it.
- The disclaimer (sr + en) is on every card, every chat answer, the CLI output, and always visible in the web footer.

### Data at a glance

| File | What | Kind |
|------|------|------|
| `data/avatar.json` | Demo client "Marko", IT employee in Belgrade: salary 215,000 RSD, fixed costs 108,300, variable plan 42,000 RSD/month | Synthetic |
| `data/statement.json` | 87 transactions, 2026-09-01 → 2026-11-20 (expensive / cheap / normal month), seed 42, `npm run gen:statement` | Synthetic (amounts = quantity × synthetic price) |
| `data/prices.json` | 25 unit prices (food, services) for the fictional client | Synthetic |
| `data/fx.json` | NBS middle rate 26.11.2026: 1 EUR = 117.6432 RSD, 1 USD = 107.3093 RSD | Public |
| `data/brokers.json` | Raiffeisen, Ilirika, Kapital RS, XTB: licence, fund, fees from each published tariff (`null` = not published) | Public |
| `data/portfolio.json` | 3 demo positions | Client input (demo) |
| `data/market-snapshot/` | 12 US stocks × 100 daily bars, Alpha Vantage, fetched 2026-11-23 | Public |

## Kasica indicator

`src/tools/indicator.ts` is an exact port of the team's TradingView script
[`docs/kasica-indicator.pine`](docs/kasica-indicator.pine):

```
fast = EMA(close, 55); slow = EMA(close, 76); macd = fast − slow; sig1 = SMA(macd, 2) + fast
green when sig1 is rising, red when it is falling (as in Pine: red only if sig1[1] > sig1[0])
```

EMA matches Pine's `ta.ema` (α = 2/(len+1), seeded with the SMA of the first `len` values, `null` before).

**The 100-day limit:** the free Alpha Vantage tier returns the last 100 daily bars (`outputsize=compact`). EMA 76 is
valid from bar 76, so only the **last 24 bars** have a valid signal. Each result reports `validBars` and notes that
values can differ slightly from TradingView, which uses a longer history. Tests check a hand-computed fixture and the
closed form for a linear ramp.

## Tests

```bash
npm run typecheck   # TypeScript strict
npm test            # 90 vitest tests, offline (mock inference, fixture market data)
```

They cover every tool (budget, indicator, market stats, broker costs, P/L in USD/RSD/EUR), statement determinism and
the ≥15% spread between months, the concurrency proof, both cross-checks, the judge (timeout, exactly 5 cards, an
injected unsourced number and an invented number being removed), chat routing, follow-ups, Cyrillic and English
questions, the `MAX_LLM_CALLS` guard, and the web
server (`/` → 200, `POST /api/report` → 5 cards, SSE events, data files).

## Commands

| Command | What it does |
|---------|--------------|
| `npm run demo:mock` | CLI report, offline |
| `npm run demo:live` | CLI report with DeepSeek (needs `.env`) |
| `npm run dev` | Web app with hot reload (mock) |
| `npm run build` / `npm start` | Build the web app / serve it (`-- --mode=live` for DeepSeek) |
| `npm test` / `npm run typecheck` | Tests / type check |
| `npm run gen:statement` | Regenerate the synthetic statement (`-- --seed=N`) |
| `npm run fetch:market` | Refresh the Alpha Vantage snapshot (once per day, needs a key) |

## Project layout

```
src/runtime/   kasica.ts (createKasica: one runtime per session), inference.ts (mock/live, DeepSeek, MAX_LLM_CALLS),
               mock-runner.ts, observer.ts (event log, timeline, SSE), events.ts, specs.ts
src/agents/    budget, opportunities, brokers, portfolio (specialists), judge.ts (agent 5), report.ts (cards +
               source check), numbers.ts (number check), chat.ts
src/tools/     pure, tested calculations: budget, indicator, market, brokers, portfolio, allocation, sourcing
src/data/      loaders, statement generator, market snapshot / fixture
server/        Express API + SSE (/api/report, /api/chat, /api/portfolio, /api/settings, /api/summary, /api/events, /data/*)
web/           React UI (Vite); all strings in web/src/i18n/{sr,en}.json
scripts/       demo.ts, generate-statement.ts, fetch-market.ts
data/          all input data + data/README.md
docs/          kasica-indicator.pine, mozaik-notes.md (Mozaik 4.2.0 API as installed), screenshot.png
test/          vitest suites
```

`@mozaik-ai/core` is pinned to **4.2.0**: version 5 replaced the runtime API (`defineRuntime`, `runLoop`, situation
handlers) that this project is built on. See [`docs/mozaik-notes.md`](docs/mozaik-notes.md).

## Team

- Nikola Najić
- Krle
- Deki

## License

[MIT](LICENSE)

---

**Not financial advice.** Kasica is a hackathon project that reports on synthetic and public data. It does not
place orders, move money or give investment, legal or tax advice. / **Ovo nije finansijski savet.**
