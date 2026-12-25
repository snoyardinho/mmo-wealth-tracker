// Round planner: spreads your chaos and gold over a few items. Prices are the last hours' real trades.
import { EX_FEE, CHAOS_FEE } from './calc.js';

export const DIVINE_FEE = 800, SHARE_OF_HOUR = 0.1, PER = 30000, BAG_PART = 1140;
const MIN_GAP = 0.15, KEEP_GAP = 0.08, MIN_PER_HOUR = 20, MIN_OPEN = 0.75, MAX_QTY = 500;

/** Cost, income and gold for `qty` of one item. Divine sales need whole Divines, so `qty` can shrink to fit, or null when it can't. Their gold includes swapping the Divines back to Chaos. */
export function line(c, qty, rates) {
  if (c.way === 'exalted') {
    const ex = Math.ceil(c.buy * qty), sold = Math.floor(c.sell * qty), cost = ex / rates.exPerChaos;
    return { ...c, qty, pay: ex, get: sold, cost, income: sold, profit: sold - cost, gold: ex * EX_FEE + qty * c.fee + sold * CHAOS_FEE };
  }
  const divine = Math.floor(c.sell * qty + 1e-9); if (!divine) return null;
  const need = Math.min(qty, Math.ceil(divine / c.sell - 1e-9)), pay = Math.ceil(c.buy * need), income = divine * rates.chaosPerDivine;
  return { ...c, qty: need, pay, get: divine, cost: pay, income, profit: income - pay, gold: need * c.fee + divine * DIVINE_FEE + Math.floor(income) * CHAOS_FEE };
}
/** Chaos profit for every 30,000 gold, from the prices of one item. */
export const perGold = (c, rates) => {
  const cost = c.way === 'exalted' ? c.buy / rates.exPerChaos : c.buy, income = c.way === 'exalted' ? c.sell : c.sell * rates.chaosPerDivine;
  const gold = c.fee + (c.way === 'exalted' ? c.buy * EX_FEE + c.sell * CHAOS_FEE : c.sell * DIVINE_FEE + income * CHAOS_FEE);
  return ((income - cost) / gold) * PER;
};
/** The worst prices that still leave `gap`: most to pay, and least to get when you pay the planned price. */
export const limitsFor = (l, rates, gap = MIN_GAP) => (l.way === 'exalted'
  ? { pay: (l.sell * rates.exPerChaos) / (1 + gap), get: (l.buy / rates.exPerChaos) * (1 + gap) }
  : { pay: (l.sell * rates.chaosPerDivine) / (1 + gap), get: (l.buy * (1 + gap)) / rates.chaosPerDivine });

/** Good enough for a plan: a 15% gap now, open most of the last hours, enough trades, and a known fee. */
export const goodEnough = (c) => c.hours > 0 && c.fee !== null && c.gap >= MIN_GAP && c.open / c.hours >= MIN_OPEN && c.perHour >= MIN_PER_HOUR;

/** The most of one item this money allows, or null. */
export function biggest(c, chaos, gold, rates, keep = KEEP_GAP) {
  let pick = null;
  for (let q = c.cap; q >= 1; q--) { const l = line(c, q, rates); if (!l) break; if (l.cost <= chaos && l.gold <= gold && l.profit / l.cost >= keep && (!pick || l.profit > pick.profit)) pick = l; }
  return pick;
}
/** Every way to trade the items in the list, with the fee and the most to buy in one round. Items without a known fee get `fee: null`. */
export const ways = (rows, feeOf, capOf = () => Infinity) => rows.flatMap((r) => {
  const plain = r.ex && r.chaos ? { buy: r.ex, sell: r.chaos, gap: r.gap, low: r.lowGap, open: 0, hours: 0, perHour: Math.min(r.soldPerHour, r.boughtPerHour) } : null;
  return [['exalted', r.exalted ?? plain], ['divine', r.divine]].filter(([, x]) => x).map(([way, x]) => ({ ...x, name: r.name, way, fee: feeOf(r.name),
    cap: Math.min(MAX_QTY, most(way, x), way === 'exalted' ? capOf(r.name) : Infinity) }));
});
/** A tenth of an hour's trades, or up to a quarter when that is what 1 Divine takes. */
function most(way, x) {
  const part = Math.max(1, Math.floor(x.perHour * SHARE_OF_HOUR)), one = way === 'divine' ? Math.ceil(1 / x.sell - 1e-9) : 1;
  return one > part && one <= x.perHour * 0.25 ? one : part;
}

/** Best mix found for this money, with at most `share` of the chaos in one item. Leaves out one chosen item at a time while that finds a better mix. */
export function planRound(list, money, rates, most = 4, share = 1) {
  let best = greedy(list, money, rates, most, share);
  for (let better = true; better;) {
    better = false;
    for (const { name } of best.lines) {
      const rest = list.filter((c) => c.name !== name), next = greedy(rest, money, rates, most, share);
      if (next.profit > best.profit + 1e-9) { best = next; list = rest; better = true; break; }
    }
  }
  return best;
}
/** Tries different weights between saving gold and saving chaos, and keeps the highest profit. */
function greedy(list, money, rates, most, share) {
  let best = { lines: [], profit: 0, cost: 0, gold: 0 };
  for (let w = 0; w <= 10; w++) {
    const weight = (l) => (w * l.gold) / Math.max(1, money.gold) + ((10 - w) * l.cost) / Math.max(1, money.chaos);
    const order = list.map((c) => ({ c, one: line(c, c.cap, rates) })).filter((x) => x.one?.profit > 0).sort((a, b) => b.one.profit / weight(b.one) - a.one.profit / weight(a.one));
    const lines = []; let chaos = money.chaos, gold = money.gold;
    for (const { c } of order) {
      if (lines.length >= most) break;
      if (lines.some((l) => l.name === c.name)) continue;
      const pick = biggest(c, Math.min(chaos, money.chaos * share), gold, rates);
      // One item for almost nothing is not worth the clicks.
      if (!pick || pick.profit < Math.max(1, money.chaos * 0.005)) continue;
      lines.push(pick); chaos -= pick.cost; gold -= pick.gold;
    }
    const profit = lines.reduce((s, l) => s + l.profit, 0);
    if (profit > best.profit + 1e-9) best = { lines, profit, cost: money.chaos - chaos, gold: money.gold - gold };
  }
  return best;
}
/** The one swap at the start: Exalted for every Exalted buy, minus what you hold. */
export function firstSwap(lines, have, rates) {
  const need = lines.filter((l) => l.way === 'exalted').reduce((s, l) => s + l.pay, 0), want = Math.max(0, need - have);
  return { need, want, chaos: Math.ceil(want / rates.exPerChaos) };
}
