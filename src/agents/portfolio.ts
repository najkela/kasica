import type { Agent } from '@mozaik-ai/core';
import { fmt, langOf } from '../format.js';
import { markFinish, publish, type KasicaContext } from '../runtime/context.js';
import { EV, type ReadyPayload } from '../runtime/events.js';
import { sequence, type MockView } from '../runtime/mock-runner.js';
import { portfolioPL } from '../tools/portfolio.js';
import type { Currency } from '../types.js';
import { createSpecialist, reportMarker } from './specialist.js';
import { codeTool } from './tools.js';

export const PORTFOLIO_INSTRUCTION = `You are agent 4 of Kasica: Portfolio.
The client enters purchases (symbol, quantity, buy price, date). Use get_portfolio_pl to get the profit/loss per
position and in total, in % and in the client's investment currency, from the latest market snapshot close.
Then call submit_portfolio with a short, neutral comment. Mention when positions are demo data.`;

const currencyArg = { currency: { type: 'string', enum: ['USD', 'EUR', 'RSD'] } };

export function createPortfolioAgent(ctx: KasicaContext): Agent {
  const pl = (currency?: unknown) =>
    portfolioPL(ctx.state.portfolioEntries, ctx.data.market, (currency as Currency) ?? ctx.state.settings.investCurrency, ctx.state.fx);
  return createSpecialist(ctx, {
    key: 'portfolio',
    name: 'Portfolio',
    instruction: PORTFOLIO_INSTRUCTION,
    submitToolName: 'submit_portfolio',
    prompt: (ctx, reportId) =>
      `${reportMarker(reportId)} Language: ${ctx.state.settings.lang}. Investment currency: ${ctx.state.settings.investCurrency}. Report the portfolio P/L and submit it.`,
    makeTools: (ctx, reportId, selfId) => [
      codeTool('get_portfolio_pl', 'P/L per position and in total (% and amount) in the given currency (default: the client investment currency).', currencyArg, [], ({ currency }) => {
        const r = pl(currency);
        return { ...r, positionCount: r.positions.length };
      }),
      codeTool(
        'submit_portfolio',
        'Submit a short comment; code attaches the P/L numbers in the client investment currency.',
        { comment: { type: 'string' } },
        ['comment'],
        ({ comment }) => {
          if (reportId === 'manifest' || reportId !== ctx.state.currentReportId) return { ok: false, reason: 'stale report' };
          if (ctx.state.portfolio) return { ok: false, reason: 'already submitted for this report' };
          ctx.state.portfolio = pl(undefined);
          ctx.state.portfolio.comment = String(comment ?? '');
          markFinish(ctx, 'portfolio', reportId);
          publish(ctx, selfId, EV.portfolioReady, { reportId, agent: 'portfolio' } satisfies ReadyPayload);
          return { ok: true };
        },
      ),
    ],
    mockPolicy: portfolioMockPolicy,
  });
}

export const portfolioMockPolicy = sequence(
  [{ call: 'get_portfolio_pl' }, (v: MockView) => ({ call: 'submit_portfolio', args: { comment: mockComment(v) } })],
  () => 'Portfolio submitted.',
);

function mockComment(v: MockView): string {
  const lang = langOf(v.userMessage);
  const r = v.results.get_portfolio_pl;
  const pct = r.totalPlPct.value as number;
  const amt = r.totalPl.value as number;
  const demo = r.positions.some((p: { demo: boolean }) => p.demo);
  if (lang === 'en') {
    return `Your investments are ${pct >= 0 ? 'up' : 'down'} ${fmt(Math.abs(pct), 'en')}% (${fmt(Math.abs(amt), 'en')} ${r.currency}) across ${r.positionCount} positions.${demo ? ' The seed positions are demo data.' : ''}`;
  }
  return `Vaše investicije su ${pct >= 0 ? 'u plusu' : 'u minusu'} ${fmt(Math.abs(pct), 'sr')}% (${fmt(Math.abs(amt), 'sr')} ${r.currency}) na ${r.positionCount} pozicije.${demo ? ' Početne pozicije su demo podaci.' : ''}`;
}
