import { loadData } from '../src/data/load.js';
import type { FxRates } from '../src/types.js';

/**
 * Fixed FX for the integration tests whose expectations were computed by hand on the fixture market series
 * (allowance per position, which candidate fits, cost %). The app itself uses data/fx.json (NBS 26.11.2026).
 */
export const TEST_FX: FxRates = {
  USD: { value: 101.85, source: 'test FX rate (fixed for hand-computed expectations)', asOf: '2026-11-20' },
  EUR: { value: 117.18, source: 'test FX rate (fixed for hand-computed expectations)', asOf: '2026-11-20' },
};

export const fixtureData = () => ({ ...loadData({ market: 'fixture' }), fx: TEST_FX });
