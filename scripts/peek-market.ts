/** Dev helper: prints the Kasica signal, last close, 30-day change and sizing per symbol (no network). */
import { loadData } from '../src/data/load.js';
import { analyseAll, sizeCandidates } from '../src/tools/market.js';

for (const kind of ['auto', 'fixture'] as const) {
  const d = loadData({ market: kind });
  const s = sizeCandidates(analyseAll(d.market), { value: 113750, source: 'peek', asOf: 'peek' }, d.fx);
  console.log(`\n${d.marketKind}:`);
  for (const c of s) {
    const pos = c.position ? ` qty ${c.position.qty.value} = $${c.position.amount.value}` : '';
    console.log(`  ${c.symbol.padEnd(5)} ${c.indicator.signal.padEnd(5)} close ${c.lastClose.value} 30d ${c.change30dPct.value}%${pos}`);
  }
}
