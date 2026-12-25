// Gold from vendors: Regal the good blue items, then sell rares with an Omen of Bartering.
import { profitOf } from './stats.js';

export const USUAL_GOLD_PER_CHAOS = 6900; // Rain's trades up to 2026-12-25
export const OMEN_FEE = 120, REGAL_FEE = 120;
const GOOD = 0.8, SAFE = 0.95, BATCH = 10;
const TYPED_FOR = 2 * 60 * 60 * 1000;

/** Third test: 7 big hits, and 13 low ones that were sold back at about their normal price (2,362 on average). */
export const TEST_3 = [[2354, 23540], [2594, 25940], [2113, 16904], [2965, 32615], [3066, 33726], [2493, 27423], [2280, 15960], ...Array.from({ length: 13 }, () => [2362, 2362])];

/** The 40 Omen sales and 8 Regals measured on 2026-12-25: [normal price, price with the Omen] and [blue price, rare price]. */
export const MEASURED = {
  omens: [[1884, 209], [1274, 7644], [1403, 467], [3722, 1861], [3419, 34190], [2467, 12335], [1517, 505], [1863, 465], [1088, 108], [2176, 17408],
    [3468, 31212], [3052, 508], [2529, 2529], [2327, 13962], [2258, 1129], [2192, 10960], [2348, 25828], [1923, 3846], [1780, 7120], [1608, 1608], ...TEST_3],
  regals: [[756, 1884], [1043, 2467], [888, 2176], [889, 2192], [863, 2348], [817, 1923], [813, 1780], [707, 1608]],
};

/** How much gold your trades use to earn 1 chaos. Fewer than 3 finished trades, or no profit, uses the usual number. */
export function goldPerChaos(trades) {
  const done = trades.filter((t) => t.status === 'done'), profit = done.reduce((s, t) => s + profitOf(t), 0);
  const gold = trades.filter((t) => t.status === 'done' || t.status === 'cancelled').reduce((s, t) => s + (t.gold || 0), 0);
  return done.length >= 3 && profit > 0 && gold > 0 ? { value: gold / profit, trades: done.length } : { value: USUAL_GOLD_PER_CHAOS, trades: 0 };
}

/** Chaos for one: what you typed counts for 2 hours, after that the poe.ninja average again. */
export function priceNow(typed, average, at = Date.now()) {
  if (typed?.perChaos > 0 && at - Date.parse(typed.at) < TYPED_FOR) return { chaos: 1 / typed.perChaos, from: 'typed' };
  return average > 0 ? { chaos: average, from: 'average' } : null;
}
export const costInGold = (chaos, fee, value) => chaos * value + fee;

// A result below the normal price is bought back and sold normally, so it gains nothing and loses only the Omen.
const gainOf = ([normal, got]) => Math.max(0, got / normal - 1);

/** Every possible total gain of n Omens with its chance, highest first. Gains are rounded to 0.1. */
export function totals(omens, n = BATCH) {
  let sums = new Map([[0, 1]]);
  const each = omens.map((o) => Math.round(gainOf(o) * 10));
  for (let i = 0; i < n; i++) {
    const next = new Map();
    for (const [s, p] of sums) for (const g of each) next.set(s + g, (next.get(s + g) ?? 0) + p / each.length);
    sums = next;
  }
  return [...sums].map(([s, p]) => [s / 10, p]).sort((a, b) => b[0] - a[0]);
}
/** Chance that n items at this price earn more than their n Omens cost. */
export const chance = (sums, price, omenCost, n = BATCH) => sums.reduce((c, [s, p]) => c + (s * price > n * omenCost ? p : 0), 0);
function priceFor(sums, wanted, omenCost, n = BATCH) {
  let c = 0;
  for (const [s, p] of sums) { c += p; if (c >= wanted) return s > 0 ? (n * omenCost) / s : Infinity; }
  return Infinity;
}

/** The price limits in gold at the current Omen and Regal cost. */
export function limits({ omens, regals }, omenCost, regalCost) {
  const sums = totals(omens), average = omens.reduce((s, o) => s + gainOf(o), 0) / omens.length;
  const times = regals.reduce((s, r) => s + r[1], 0) / regals.reduce((s, r) => s + r[0], 0);
  const good = priceFor(sums, GOOD, omenCost), regalEven = regalCost / (times - 1);
  return { sums, times, even: omenCost / average, good, safe: priceFor(sums, SAFE, omenCost), regalEven, blueOmen: Math.max(good / times, regalEven), blueRegal: regalEven * 1.8 };
}

/** What to do with one item: 'omen', 'regal-omen', 'regal' or 'sell'. */
export function advise(item, lim) {
  if (item.after) return item.after >= lim.good ? 'omen' : 'sell';
  if (!item.blue) return item.price >= lim.good ? 'omen' : 'sell';
  return item.price >= lim.blueOmen ? 'regal-omen' : item.price >= lim.blueRegal ? 'regal' : 'sell';
}

/** Result of a list of items against selling them as they were. Low results count at the normal price, because you buy them back. */
export function batchResult(items, omenChaos, regalChaos, value) {
  const sold = items.filter((i) => i.sold), regals = sold.filter((i) => i.blue && i.after).length, omens = sold.length;
  const plain = sold.reduce((s, i) => s + i.price, 0), end = sold.reduce((s, i) => s + Math.max(i.sold, i.after || i.price), 0);
  const chaos = omens * omenChaos + regals * regalChaos, extra = end - plain - omens * OMEN_FEE - regals * REGAL_FEE;
  return { omens, regals, plain, end, chaos, extra, perChaos: chaos ? extra / chaos : 0, profit: extra / value - chaos };
}
