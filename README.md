# Kasica — five AI agents for your personal finances, on Mozaik

**What it is.** A personal-finance assistant that can be adapted to its user. This example is set up for a synthetic
demo client who lives and works in Serbia, earns in dinars and wants to start investing carefully. Press **Izveštaj / Report**: four AI agents (budget, stock opportunities, brokers, portfolio) work **at the
same time** on one shared state, check each other's proposals, and a fifth agent turns the result into five cards and
answers questions in chat (Latin, Cyrillic or English). Every number comes from code and shows its source and date.
Kasica never trades or moves money. Built on [Mozaik](https://docs.jigjoy.ai) (`@mozaik-ai/core`) for the JigJoy
Black Friday AI Hackathon, finance track.

**Demo video (2 min, Serbian subtitles):** https://youtu.be/jgd3iy_Leu8

![Kasica: free capital, the five-lane agent timeline and the report cards](docs/screenshot.png)

> **Not financial advice.** Synthetic and public data only. / **Ovo nije finansijski savet.**

## Adapting it to another user

The client is data, not code. Edit these files in [`data/`](data/) and run `npm run gen:statement` to rebuild the
synthetic statement:

- `avatar.json` — salary, opening balance, fixed costs and the monthly plan; `prices.json` — unit prices
- `portfolio.json` — positions (purchases can also be added in the app)
- `brokers.json`, `fx.json` — brokers available to the user and exchange rates, each with its source and date

Interface language and currencies are settings in the app. Current limits: the five spending categories, the supported
currencies (RSD, EUR, USD), the broker licensing rule (Serbia) and the 12 tracked US stocks are set in code; another
country or category set needs code changes. The committed replay recording belongs to the demo client.

## Run it — 3 commands, no keys

Node.js **22.12+** (tested on Node 26):

```bash
git clone https://github.com/najkela/kasica.git && cd kasica

npm ci
npm run build
npm start            # → http://localhost:5174  (mock mode: offline, deterministic, free)
```

Then press **Izveštaj**. Other ways to run it:

| Command | What you get |
|---------|--------------|
| `npm run start:replay` | Playback of a **real recorded DeepSeek run** (`data/replay/`), no key needed; the page says "Snimak live pokretanja" |
| `npm run demo:mock` | The same report in the terminal, with an agent activity chart |
| `npm run dev` | Web app with hot reload (mock) |
| `npm test` | 117 offline tests |
| `npm start -- --mode=live` | Real DeepSeek run (needs `.env`, see [Live mode](#live-mode-deepseek-optional)) |

## How the agents work in parallel

```mermaid
flowchart LR
  R([report.requested]) --> A1[1 Budget] & A2[2 Opportunities] & A3[3 Brokers] & A4[4 Portfolio]
  A2 -- "candidates.ready (proposal)" --> A1 & A3
  A1 -- "candidate.rejected (too big for the budget)" --> A2
  A3 -- "candidate.rejected (cost > 3% at a licensed broker)" --> A2
  A2 -- "candidates.revised → new proposal (max 2 rounds)" --> A1
  A2 -- "candidates.settled (passed / nothing passes)" --> J
  A1 & A3 & A4 -- "*.ready" --> J[5 Kasica: judge]
  J --> C([report.ready: 5 cards])
```

- One `report.requested` event starts agents 1–4 at the same moment; each runs its own Mozaik loop fire-and-forget,
  so no agent waits for another. They share one `AppState`.
- **Negotiation over events.** Agent 2 proposes stocks; agents 1 and 3 check every proposal.
  - **Round 0** splits the monthly investable amount — 50% of projected free capital — between up to 3 green stocks
    (today 3), so each position gets a third of it.
  - If nothing passes, agent 2 answers with a new proposal. **Round 1** gives that whole 50% amount to **one**
    position: the same stock with a larger amount, or another green stock. Both agents check it again; at most 2
    rounds.
  - **What changes and what does not:** the 50%-of-free-capital limit and the 3% cost limit are never changed. The
    split does change: the budget check allows "investable ÷ number of proposed positions" per position, so with one
    position it allows the whole amount instead of a third.
  - "Nothing passes" is a valid, explained result. Only brokers licensed in Serbia with a published tariff decide;
    the cheaper XTB is shown separately, for comparison only.
- Agent 5 starts only when all four results are in and the negotiation is settled, then checks that every number has
  a source and writes the cards.
- The activity panel shows five lanes (overlap = parallel work) and the negotiation in order: proposal → rejection
  with reason → new proposal → outcome. `test/concurrency.test.ts` and `test/crosschecks.test.ts` prove both.

---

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

### Replay of a recorded live run

`npm run demo:live -- --record` saves one real run (public events, report, agent texts, chat answers; no keys, no
request headers) to `data/replay/`. `npm run start:replay` plays the newest recording with the recorded order and
timing; the page shows **"Snimak live pokretanja"** with the date and models, and only the recorded questions can be
asked. The committed recording is from 2026-11-27 (deepseek-v4-flash + deepseek-v4-pro, 61 calls, report + 5
questions). Its events and agent texts are as recorded; afterwards only one data-source label was renamed
(to "Kasica demo data").

## What the five cards say

| # | Card | Agent | Example headline (mock run) |
|---|------|-------|------------------|
| 1 | Budget | Budget & savings | "You have 113,750 RSD of free capital left; you overspent on: Entertainment (+31.8%) — adjust your plan." |
| 2 | Opportunities | Investment opportunities | "KO shows green on the Kasica indicator — check whether it interests you. Data analysis, not investment advice." (details: the whole negotiation) |
| 3 | Broker | Brokers & risk | "KO: Raiffeisen banka a.d. Beograd, cost 10.96 USD (2.29%) for a 479.4 USD purchase (commission only)." |
| 4 | Portfolio | Portfolio | "Your investments are up 29.18% and 675.64 USD." |
| 5 | Kasica | Main agent & judge | "This is your report — how can I help?" |

## Architecture details

All five agents, the client and an observer are Mozaik participants in one runtime (`defineRuntime`). There is no
central scheduler: every participant reacts to events through its own `SituationSpecification`. The observer writes
every event to `logs/events-*.jsonl` and feeds the live activity panel over SSE.

### Shared state

All agents read and write one `AppState` (a Mozaik `RuntimeState`): settings (language, living and investment
currency), FX rates, `budget`, `candidates`, `brokerAnalysis`, `candidateCosts`, `portfolio`, the cross-check
verdicts, the facts each tool returned (used by the number check), the final `report`, and a `timeline` with every
agent's start and finish. Agents 1–4 hand in their results through submit tools (`submit_budget`,
`submit_candidates`, `submit_brokers`, `submit_portfolio`): the tool writes the code-computed numbers into the state
and publishes the matching `*.ready` event. The model only adds text.

### Checks between agents

- **Budget → Opportunities.** Agent 2 starts without the budget (default 500 USD positions). On `budget.ready` it
  resizes every position to its share of 50% of the projected free capital and re-publishes `candidates.ready`.
- **Opportunities → Budget and Brokers.** On every sized `candidates.ready`, agent 1 rejects a position larger than
  the free capital allotted to it, and agent 3 rejects one that costs more than 3% even at the cheapest broker that
  may be offered (licensed in Serbia, sells shares, publishes its tariff) → `candidate.rejected { by, reason, version }`.
  The reason is written in the interface language. XTB is never part of the decision.
- **Negotiation.** If nothing passes, agent 2 publishes `candidates.revised` and a new `candidates.ready`; both checks
  run again; `candidates.settled` ends it (at most 2 counter-proposals). With today's data: TSLA and JNJ are too big
  for the budget, KO (1 share) costs 11.43% at Raiffeisen → agent 2 proposes KO 5 shares = 479.40 USD → 2.29% → passes.
- **Judge.** Agent 5 waits for `candidates.settled`, applies the verdicts of the final proposal and shows the whole
  negotiation in the Opportunities card.

Recorded live run (DeepSeek, `data/replay/`): the four specialists start within 1 ms of each other and finish at
3.1 s (portfolio), 4.4 s (opportunities), 6.8 s (brokers) and 12.8 s (budget); the negotiation round right after the
budget takes 2 ms (it is code); the judge runs from 12.8 s to 21.0 s.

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
npm test            # 117 vitest tests, offline (mock inference, fixture market data)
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
