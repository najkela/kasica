/**
 * Web server. `npm run dev` (Vite middleware, hot reload) · `npm run build && npm start` (serves dist/web).
 * Mode: `--mode=live` for DeepSeek (explicit flag only); default mock (offline). MAX_LLM_CALLS guard applies.
 */
import { resolveMode } from '../src/runtime/inference.js';
import { createKasica } from '../src/runtime/kasica.js';
import { createApp } from './app.js';
import { loadLatestRecording } from '../src/runtime/replay.js';

async function main(): Promise<void> {
  // Live (paid) mode only with an explicit --mode=live flag, never silently from the environment.
  // Replay: play the newest recording in data/replay/ (a real live run) — no key, no model calls.
  const replay = process.argv.includes('--mode=replay') ? loadLatestRecording() : undefined;
  if (process.argv.includes('--mode=replay') && !replay) throw new Error('No recording in data/replay/ (record one with npm run demo:live -- --record).');
  const mode = replay ? 'mock' : resolveMode(process.argv.slice(2), {});
  if (mode === 'live') {
    try {
      process.loadEnvFile('.env');
    } catch {
      /* rely on the environment */
    }
  }
  const dev = process.argv.includes('--dev');
  const k = createKasica({ mode, mock: { minDelayMs: 150, maxDelayMs: 600 } });
  let devMiddleware;
  if (dev) {
    const { createServer } = await import('vite');
    const vite = await createServer({ configFile: 'vite.config.ts', server: { middlewareMode: true }, appType: 'spa' });
    devMiddleware = vite.middlewares;
  }
  const speed = Number(process.env.REPLAY_SPEED ?? 1) || 1;
  const app = createApp(k, { mode: replay ? 'replay' : mode, staticDir: 'dist/web', devMiddleware, ...(replay ? { replay: { ...replay, speed } } : {}) });
  const port = Number(process.env.PORT ?? 5174);
  app.listen(port, () => {
    const what = replay ? `replay of ${replay.file} (recorded ${replay.recording.recordedAt})` : mode;
    console.log(`Kasica (${what}${dev ? ', dev' : ''}) → http://localhost:${port}   market data: ${k.ctx.data.marketKind}   log: ${k.logFile}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
