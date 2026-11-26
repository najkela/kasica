/**
 * Web server. `npm run dev` (Vite middleware, hot reload) · `npm run build && npm start` (serves dist/web).
 * Mode: `--mode=live` for DeepSeek (explicit flag only); default mock (offline). MAX_LLM_CALLS guard applies.
 */
import { resolveMode } from '../src/runtime/inference.js';
import { createKasica } from '../src/runtime/kasica.js';
import { createApp } from './app.js';

async function main(): Promise<void> {
  // Live (paid) mode only with an explicit --mode=live flag, never silently from the environment.
  const mode = resolveMode(process.argv.slice(2), {});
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
  const app = createApp(k, { mode, staticDir: 'dist/web', devMiddleware });
  const port = Number(process.env.PORT ?? 5174);
  app.listen(port, () => {
    console.log(`Kasica (${mode}${dev ? ', dev' : ''}) → http://localhost:${port}   market data: ${k.ctx.data.marketKind}   log: ${k.logFile}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
