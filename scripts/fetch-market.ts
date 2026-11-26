/**
 * The ONLY place that calls Alpha Vantage (free key: 25 requests/day, 5/min).
 * Writes data/market-snapshot/<SYMBOL>.json + _meta.json and refuses to run twice on the same day.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { SYMBOLS } from '../src/data/market.js';

const DIR = 'data/market-snapshot';
const META = `${DIR}/_meta.json`;
const GAP_MS = 13_000;

function loadEnv(): void {
  try {
    process.loadEnvFile('.env');
  } catch {
    /* no .env — rely on the process environment */
  }
}

async function main(): Promise<void> {
  loadEnv();
  const key = process.env.ALPHAVANTAGE_API_KEY;
  if (!key || key.startsWith('your-')) {
    console.log('ALPHAVANTAGE_API_KEY is not set — nothing fetched. The app falls back to data/market-snapshot-fixture/ (FIXTURE — not real market data).');
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  if (existsSync(META)) {
    const meta = JSON.parse(readFileSync(META, 'utf8')) as { fetchedOn?: string };
    if (meta.fetchedOn === today) {
      console.log(`Market snapshot was already fetched today (${today}). Refusing to call Alpha Vantage again (free tier: 25 requests/day).`);
      return;
    }
  }
  mkdirSync(DIR, { recursive: true });
  // Write the meta first so that even an interrupted run counts as today's run.
  writeFileSync(META, `${JSON.stringify({ fetchedOn: today, status: 'in-progress' }, null, 2)}\n`);

  const ok: string[] = [];
  const failed: { symbol: string; reason: string }[] = [];
  let asOf = '';
  for (const [i, symbol] of SYMBOLS.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, GAP_MS));
    const url = `https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&outputsize=compact&symbol=${symbol}&apikey=${encodeURIComponent(key)}`;
    try {
      const res = await fetch(url);
      const body = (await res.json()) as Record<string, any>;
      const series = body['Time Series (Daily)'] as Record<string, Record<string, string>> | undefined;
      if (!series) {
        const reason = String(body.Note ?? body.Information ?? body['Error Message'] ?? `HTTP ${res.status}`).slice(0, 200);
        failed.push({ symbol, reason });
        console.log(`✗ ${symbol}: ${reason}`);
        continue;
      }
      const bars = Object.entries(series)
        .map(([date, v]) => ({
          date,
          open: Number(v['1. open']),
          high: Number(v['2. high']),
          low: Number(v['3. low']),
          close: Number(v['4. close']),
          volume: Number(v['5. volume']),
        }))
        .sort((a, b) => (a.date < b.date ? -1 : 1));
      const last = bars[bars.length - 1]!.date;
      asOf = asOf > last ? asOf : last;
      writeFileSync(
        `${DIR}/${symbol}.json`,
        `${JSON.stringify({ symbol, source: `Alpha Vantage TIME_SERIES_DAILY (outputsize=compact), fetched ${today}`, asOf: last, fetchedOn: today, bars }, null, 1)}\n`,
      );
      ok.push(symbol);
      console.log(`✓ ${symbol}: ${bars.length} bars, last ${last}`);
    } catch (err) {
      failed.push({ symbol, reason: err instanceof Error ? err.message : String(err) });
      console.log(`✗ ${symbol}: ${String(err)}`);
    }
  }
  writeFileSync(META, `${JSON.stringify({ fetchedOn: today, asOf, ok, failed, status: 'done' }, null, 2)}\n`);
  console.log(`Done: ${ok.length}/${SYMBOLS.length} symbols written to ${DIR}/`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
