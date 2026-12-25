// Reads the game's own Currency Exchange history: every trade of each finished hour, no login needed.
// https://www.pathofexile.com/developer/docs/reference (Currency Exchange)
import fs from 'node:fs';

const PREFIX = 'Metadata/Items/', CHAOS = 'Currency/CurrencyRerollRare', DIVINE = 'Currency/CurrencyModValues', EXALTED = 'Currency/CurrencyAddModToRare';
const MONEY = { [CHAOS]: 'chaos', [DIVINE]: 'divine', [EXALTED]: 'exalted' };
/** The game's internal item ids with their names, matched by comparing prices and sales with poe.ninja (2026-12-25). */
const NAMES = JSON.parse(fs.readFileSync(new URL('./seed/ids.json', import.meta.url), 'utf8'));
export const HOURS = 8;
const NOW = 2; // the newest hours that count as the price now
const HOUR = 3600;

/** Keeps the pairs we need from one hour: { rates, items: { name: { chaos: [amount, price], ... } } }, or null without the main rates. */
export function digest(data, league) {
  const items = {}, core = {};
  for (const m of data?.markets ?? []) {
    if (m.league !== league || m.market_pair?.length !== 2) continue;
    const [a, b] = m.market_pair.map((x) => x.replace(PREFIX, ''));
    for (const [item, pay] of [[a, b], [b, a]]) {
      const got = m.volume_traded[PREFIX + item], paid = m.volume_traded[PREFIX + pay], name = NAMES[item];
      if (!MONEY[pay] || !got || !paid) continue;
      if (MONEY[item]) core[`${MONEY[item]}/${MONEY[pay]}`] = paid / got;
      else if (name) (items[name] ??= {})[MONEY[pay]] = [got, paid / got];
    }
  }
  const exPerChaos = core['chaos/exalted'], chaosPerDivine = core['divine/chaos'];
  return exPerChaos && chaosPerDivine ? { exPerChaos, chaosPerDivine, items } : null;
}

const median = (list) => { const a = [...list].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const average = (list) => { const n = list.reduce((s, [q]) => s + q, 0); return n ? list.reduce((s, [q, p]) => s + q * p, 0) / n : null; };

/**
 * One way to trade an item. `buy` and `sell` name the currencies, `value` gives the chaos worth of 1 of a currency at an hour's rates.
 * The prices are careful: the worse of the newest hours and the middle of all hours, so a few crash sales can't fake a gap.
 */
function route(hours, name, buy, sell, value) {
  const both = hours.map((h) => ({ h, b: h.items[name]?.[buy], s: h.items[name]?.[sell] })).filter((x) => x.b && x.s);
  const newest = both.filter((x) => hours.indexOf(x.h) < NOW);
  if (!newest.length || both.length < Math.min(3, hours.length)) return null;
  const worth = (k, side) => (x) => x[side][1] * value(k, x.h), inBuy = worth(buy, 'b'), inSell = worth(sell, 's');
  const now = (f, side) => average(newest.map((x) => [x[side][0], f(x)]));
  const b = Math.max(now(inBuy, 'b'), median(both.map(inBuy))), s = Math.min(now(inSell, 's'), median(both.map(inSell)));
  const gaps = both.map((x) => inSell(x) / inBuy(x) - 1);
  const perHour = (k) => hours.reduce((t, h) => t + (h.items[name]?.[k]?.[0] ?? 0), 0) / hours.length;
  return { buy: b / value(buy, hours[0]), sell: s / value(sell, hours[0]), gap: s / b - 1, low: Math.min(...gaps), open: gaps.filter((g) => g >= 0.08).length, hours: hours.length, perHour: Math.round(Math.min(perHour(buy), perHour(sell))) };
}

/** Rows for both routes from digests, newest hour first. */
export function hourlyRows(hours) {
  const value = (k, h) => (k === 'exalted' ? 1 / h.exPerChaos : k === 'divine' ? h.chaosPerDivine : 1);
  return [...new Set(hours.flatMap((h) => Object.keys(h.items)))].map((name) => ({ name, exalted: route(hours, name, 'exalted', 'chaos', value), divine: route(hours, name, 'chaos', 'divine', value) })).filter((r) => r.exalted || r.divine);
}

export class Hourly {
  constructor(file, base = 'https://web.poecdn.com') { this.file = file; this.base = base; this.saved = {}; try { this.saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ } }

  async hour(id, league) {
    const r = await fetch(`${this.base}/api/currency-exchange/poe2/${id}`, { headers: { 'User-Agent': 'poe2-flip-tracker (local personal tool)', Accept: 'application/json' }, signal: AbortSignal.timeout(45000) });
    if (!r.ok) throw new Error(`the game's price page answered ${r.status}`);
    return digest(await r.json(), league);
  }

  /** The last finished hours, newest first. Only hours that are not saved yet are downloaded. */
  async load(league, at = Date.now()) {
    if (this.saved.league !== league) this.saved = { league, hours: {} };
    const newest = Math.floor(at / 1000 / HOUR) * HOUR - HOUR, ids = Array.from({ length: HOURS }, (_, i) => newest - i * HOUR), have = this.saved.hours;
    const todo = ids.filter((id) => !have[id]); let error = null;
    await Promise.all([0, 1, 2].map(async () => { while (todo.length) { const id = todo.shift(); try { const d = await this.hour(id, league); if (d) have[id] = d; } catch (e) { error = e; } } }));
    for (const id of Object.keys(have)) if (Number(id) < ids.at(-1)) delete have[id];
    const got = ids.filter((id) => have[id]);
    // Prices older than 3 hours are worse than the daily averages.
    if (!got.length || newest - got[0] > 2 * HOUR) throw error ?? new Error('the game sent no prices');
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.saved)); fs.renameSync(`${this.file}.tmp`, this.file);
    const hours = got.map((id) => have[id]);
    return { until: new Date((got[0] + HOUR) * 1000).toISOString(), hours: hours.length, exPerChaos: hours[0].exPerChaos, chaosPerDivine: hours[0].chaosPerDivine, rows: hourlyRows(hours) };
  }
}
