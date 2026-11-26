import { readFileSync, writeFileSync } from 'node:fs';
import { generateStatement, variableSpendByMonth, type AvatarData, type PricesData } from '../src/data/statement.js';

const seedArg = process.argv.find((a) => a.startsWith('--seed='));
const seed = seedArg ? Number(seedArg.slice('--seed='.length)) : 42;
const avatar = JSON.parse(readFileSync('data/avatar.json', 'utf8')) as AvatarData;
const prices = JSON.parse(readFileSync('data/prices.json', 'utf8')) as PricesData;
const st = generateStatement(avatar, prices, { seed });
writeFileSync('data/statement.json', `${JSON.stringify(st, null, 2)}\n`);
console.log(`data/statement.json: ${st.transactions.length} transactions, ${st.period.from} → ${st.period.to}, seed ${seed}`);
console.log('variable spend per month (RSD):', variableSpendByMonth(st));
