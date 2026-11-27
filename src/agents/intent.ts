/**
 * What a chat question is about, from its words (Latin or Cyrillic, Serbian case forms, English).
 * Used by the specialists' own domain specifications and by the scripted (mock) answers; the live prompt gets the
 * same analysis so both modes answer the same question.
 */
import { SYMBOLS } from '../data/market.js';
import { toLatin } from './script.js';

/** Lower-case Latin without diacritics; Cyrillic is transliterated first (љ→lj, њ→nj, џ→dž, ђ→dj, ћ→c, ч→c, ш→s, ж→z). */
export function normalize(text: string): string {
  return toLatin(text).toLowerCase().replace(/đ/g, 'dj').normalize('NFD').replace(/[̀-ͯ]/g, '');
}

const words = (q: string) => ` ${normalize(q).replace(/[^\p{L}\p{N}/ ]/gu, ' ').replace(/\s+/g, ' ')} `;

/** Company names (with Serbian stems and transcriptions) for the 12 symbols in the data. */
const COMPANY: [RegExp, string][] = [
  [/ tesl/, 'TSLA'],
  [/ (apple|epl|ejpl)/, 'AAPL'],
  [/ (microsoft|majkrosoft|mikrosoft)/, 'MSFT'],
  [/ (nvidi|envidij)/, 'NVDA'],
  [/ (google|gugl|alphabet|alfabet)/, 'GOOGL'],
  [/ amazon/, 'AMZN'],
  [/ (facebook|fejsbuk|meta platform)/, 'META'],
  [/ (jp ?morgan|dzej ?pi ?morgan)/, 'JPM'],
  [/ visa /, 'V'],
  [/ (coca|koka)/, 'KO'],
  [/ (johnson|dzonson)/, 'JNJ'],
  [/ (exxon|ekson)/, 'XOM'],
];

/** Well-known companies that are NOT in Kasica's data (so we can say so instead of guessing). */
const OTHER_COMPANIES: [RegExp, string][] = [
  [/ netfliks?| netflix/, 'Netflix'],
  [/ (nike|najk)/, 'Nike'],
  [/ intel/, 'Intel'],
  [/ amd /, 'AMD'],
  [/ (disney|dizni)/, 'Disney'],
  [/ pepsi/, 'PepsiCo'],
  [/ (boeing|boing)/, 'Boeing'],
  [/ ibm /, 'IBM'],
  [/ oracle/, 'Oracle'],
  [/ uber/, 'Uber'],
  [/ airbnb/, 'Airbnb'],
  [/ spotify/, 'Spotify'],
  [/ samsung/, 'Samsung'],
  [/ toyot/, 'Toyota'],
  [/ (mcdonald|mekdonald)/, "McDonald's"],
  [/ starbucks/, 'Starbucks'],
  [/ paypal/, 'PayPal'],
  [/ palantir/, 'Palantir'],
  [/ (walmart|volmart)/, 'Walmart'],
  [/ (bitcoin|bitkoin)/, 'Bitcoin'],
  [/ nis /, 'NIS'],
  [/ telekom/, 'Telekom'],
];

const NOT_TICKERS = new Set(['USD', 'RSD', 'EUR', 'NBS', 'ETF', 'XTB', 'RS', 'PDV', 'VAT', 'AD', 'EMA', 'SMA', 'P/L', 'OK', 'NIS']);

/** Stocks the question names: in Kasica's data (symbols) and not in it (display names). */
export function stockMentions(question: string): { known: string[]; unknown: string[] } {
  const q = words(question);
  const known = new Set<string>();
  for (const [re, sym] of COMPANY) if (re.test(q)) known.add(sym);
  const raw = toLatin(question);
  for (const m of raw.matchAll(/\b[A-Z]{2,5}\b/g)) {
    const t = m[0];
    if ((SYMBOLS as readonly string[]).includes(t)) known.add(t);
  }
  const unknown = new Set<string>();
  for (const [re, name] of OTHER_COMPANIES) if (re.test(q)) unknown.add(name);
  for (const m of raw.matchAll(/\b[A-Z]{3,5}\b/g)) {
    const t = m[0];
    if (!(SYMBOLS as readonly string[]).includes(t) && !NOT_TICKERS.has(t) && /akcij|deonic|stock|share|kupi|buy/.test(q)) unknown.add(t);
  }
  return { known: [...known], unknown: [...unknown] };
}

/** "Šta da kupim?", "U šta da uložim?", "What should I buy?" — a request for a stock pick. */
export function wantsStockPick(question: string): boolean {
  return / (sta|koje?|koju|sta bih) (da |bih |treba da )?(kupim|kupujem|kupi|ulozim|investiram)| u sta da (ulozim|investiram)| what (should|do) i (buy|invest)| what to buy| which stocks? should/.test(
    words(question),
  );
}

const BUY = / (kupi|kupim|kupiti|kupovin|kupujem|priustim|priustiti|platim|buy|afford|purchase)/;
const THING = / (telefon|mobilni|laptop|racunar|kompjuter|auto|kola |bicikl|motor|patike|televizor|tv |frizider|masin|odmor|putovanj|letovanj|zimovanj|more |moru |planin|stan |phone|car |bike|computer|trip|holiday|vacation|seaside|sofa|kauc)/;

/** A purchase of a thing (not a stock), with its price if the question gives one. */
export function purchaseOfThing(question: string): { amount?: number; currency: 'RSD' | 'EUR' | 'USD' } | undefined {
  const q = words(question);
  if (/ (akcij|deonic|stock|share)/.test(q)) return undefined;
  const st = stockMentions(question);
  if (st.known.length || st.unknown.length) return undefined;
  const m = /(\d[\d.,\s]*\d|\d)\s*(hiljad\w*|k\b)?\s*(din\w*|rsd|eur\w*|evr\w*|€|usd|dolar\w*)?/.exec(normalize(question));
  const hasMoney = m && (m[3] || m[2]);
  // "Mogu li da kupim telefon?" needs a buying word; "more za 600 evra" (a trip with a price) does not.
  if (!BUY.test(q) && (!(hasMoney && THING.test(q)) || FIXED.some(([re]) => re.test(q)))) return undefined;
  if (!hasMoney && !THING.test(q)) return undefined;
  if (!m) return { currency: 'RSD' };
  let amount = Number(m[1]!.replace(/[\s.]/g, '').replace(',', '.'));
  if (m[2]) amount *= 1000;
  const cur = m[3] ?? '';
  const currency = /^(eur|evr|€)/.test(cur) ? 'EUR' : /^(usd|dolar)/.test(cur) ? 'USD' : 'RSD';
  return Number.isFinite(amount) && amount > 0 ? { amount, currency } : { currency };
}

export type BudgetTopic =
  | { kind: 'purchase'; amount?: number; currency: 'RSD' | 'EUR' | 'USD' }
  | { kind: 'fixed'; id: 'rent' | 'utilities' | 'phone' | 'loan' | 'subscriptions' }
  | { kind: 'category'; category: 'food' | 'gym' | 'comfort' | 'entertainment' | 'transport' }
  | { kind: 'balance' }
  | { kind: 'top' }
  | { kind: 'general' };

const FIXED: [RegExp, 'rent' | 'utilities' | 'phone' | 'loan' | 'subscriptions'][] = [
  [/ (kirij|stanarin|rent)/, 'rent'],
  [/ (struj|komunal|infostan|utilit|electricity)/, 'utilities'],
  [/ (telefon|internet|phone bill|mobile bill)/, 'phone'],
  [/ (kredit|rata |rate |ratu |loan)/, 'loan'],
  [/ (pretplat|subscri|striming|streaming)/, 'subscriptions'],
];
const CATEGORY: [RegExp, 'food' | 'gym' | 'comfort' | 'entertainment' | 'transport'][] = [
  [/ (hran|namirnic|suplement|food|grocer)/, 'food'],
  [/ (teretan|gym)/, 'gym'],
  [/ (komfor|masaz|kozmet|comfort)/, 'comfort'],
  [/ (zabav|izlas|provod|koncert|entertain|going out)/, 'entertainment'],
  [/ (prevoz|gorivo|taksi|autobus|transport|fuel)/, 'transport'],
];

/** Which budget question it is, so the first sentence answers exactly that. */
export function budgetTopic(question: string): BudgetTopic {
  const purchase = purchaseOfThing(question);
  if (purchase) return { kind: 'purchase', ...purchase };
  const q = words(question);
  if (wantsTopSpending(question)) return { kind: 'top' };
  for (const [re, id] of FIXED) if (re.test(q)) return { kind: 'fixed', id };
  for (const [re, category] of CATEGORY) if (re.test(q)) return { kind: 'category', category };
  if (/ (stanje|na racunu|imam na|balance|in my account)/.test(q)) return { kind: 'balance' };
  return { kind: 'general' };
}

/** "Gde mi ode najviše para?", "Na šta najviše trošim?", "Where does most of my money go?" */
export function wantsTopSpending(question: string): boolean {
  return / gde (mi |mi se |se )?(ode|odlazi|odlaze|idu|ide|trosi|potrosi)| na sta (mi )?(najvise |najvise mi )?(trosim|ode|odlazi|potrosim|ide)| najvis\w* (para|novca|trosim|potros|odlazi|ode)| najvec\w* (trosk|izdat|stavk)| where (does|do|did) (most of )?my money| biggest (expense|spend|cost)| spend (the )?most| most of my money/.test(
    words(question),
  );
}

/** "Zašto je KO odbijena?", "Why was TSLA rejected?" — the symbols asked about (empty = all rejections). */
export function rejectionQuestion(question: string): { symbols: string[] } | undefined {
  const q = words(question);
  if (!/ (zasto|zbog cega|razlog|why|reason)/.test(q) || !/ (odbij|odbacen|nije prosl|nisu prosl|ne prolaz|reject|did not pass|didn t pass|failed)/.test(q)) return undefined;
  return { symbols: stockMentions(question).known };
}

/** "Koliko košta kupovina KO?", "What does buying KO cost?" — the cost of buying a stock in Kasica's data. */
export function stockCostQuestion(question: string): { symbol: string; amount?: number } | undefined {
  if (rejectionQuestion(question)) return undefined;
  const q = words(question);
  const sym = stockMentions(question).known[0];
  if (!sym) return undefined;
  if (!/ (kosta|kostal|kostati|kostace|kosto|trosak|troskov|naknad|provizij|cost|costs|fee|fees|how much (is|does|would) (it|buying|a purchase))/.test(q)) return undefined;
  const m = /(\d[\d.,]*)\s*(usd|\$|dolar)/.exec(normalize(question));
  const amount = m ? Number(m[1]!.replace(/\.(?=\d{3}\b)/g, '').replace(',', '.')) : undefined;
  return { symbol: sym, ...(amount && Number.isFinite(amount) ? { amount } : {}) };
}

/** Plain-language summary for the live prompt (the same analysis the scripted answers use). */
export function describeQuestion(question: string): string {
  const st = stockMentions(question);
  const parts: string[] = [];
  const rq = rejectionQuestion(question);
  if (rq) parts.push(`why ${rq.symbols.join(', ') || 'candidates'} were rejected: quote the real reasons per round from get_negotiation (first sentence = the reason)`);
  const cq = stockCostQuestion(question);
  if (cq) parts.push(`cost of buying ${cq.symbol}: first sentence = the cost from stock_purchase_cost (licensed broker), then the basis of the amount`);
  if (wantsTopSpending(question)) parts.push('where the money goes: first sentence = the largest items from get_top_spending');
  if (st.known.length) parts.push(`stocks in Kasica data: ${st.known.join(', ')}`);
  if (st.unknown.length) parts.push(`stocks NOT in Kasica data (say so, never give a price): ${st.unknown.join(', ')}`);
  if (wantsStockPick(question)) parts.push('the client asks what to buy: do not recommend; show what Kasica can check');
  const t = budgetTopic(question);
  if (t.kind === 'purchase') parts.push(`purchase of a thing${t.amount ? ` for ${t.amount} ${t.currency}` : ''}: compare with free capital (check_purchase)`);
  else if (t.kind === 'fixed' || t.kind === 'category' || t.kind === 'balance')
    parts.push(`budget topic: ${t.kind === 'fixed' ? `fixed cost ${t.id}` : t.kind === 'category' ? `category ${t.category}` : 'account balance'}`);
  return parts.join('; ') || 'general';
}
