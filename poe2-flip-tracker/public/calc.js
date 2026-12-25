// All the order maths in one place. Lists come from lists.js, prices are per single item.
export const EX_FEE = 120, CHAOS_FEE = 160;
export const BAG_SLOTS = 60, STACK = 20, MAX_SWAP = 1000;
export const GOOD = 0.15, THIN = 0.08;
const EPS = 1e-9;
const up = (x) => Math.ceil(x - EPS) + 0, down = (x) => Math.floor(x + EPS);

/** Beat the top rival by a little: 1 Exalted, or 2% on pricier items. */
export const bidAbove = (top) => Math.floor(top) + Math.max(1, Math.round(top * 0.02));
/** Largest whole chaos total that is still cheaper than a seller asking `ask` each. */
export const askBelow = (ask, qty) => Math.max(0, up(ask * qty) - 1);
/** Walks a list and says what `qty` costs, or null when there is not enough. */
function take(levels, qty) {
  let left = qty, total = 0, limit = 0;
  for (const [price, stock] of levels) { const n = Math.min(left, stock); if (n <= 0) continue; total += n * price; left -= n; limit = price; if (left <= 0) return { total, limit }; }
  return null;
}

/** Price to ask: just under the first big group. A handful of cheaper sellers is ignored, they sell out first. */
export function sellPlan(sell, qty) {
  const ignore = Math.max(3, Math.floor(qty * 0.75)); let ahead = 0, ask = null;
  for (const [price, stock] of sell.asks) { if (ahead + stock > ignore) { ask = price; break; } ahead += stock; }
  if (ask === null) { ask = sell.asks.at(-1)?.[0] ?? null; ahead = Math.max(0, ahead - (sell.asks.at(-1)?.[1] ?? 0)); }
  const now = take(sell.bids, qty), quick = now ? down(now.limit * qty) : 0;
  // With nobody else selling, ask a bit more than buyers pay.
  let chaos = ask === null ? up(quick * 1.1) : askBelow(ask, qty);
  if (chaos < quick) chaos = quick;
  return { chaos, each: chaos / qty, ahead, quick };
}

/** How many Exalted one Chaos really brings, for `want` Exalted. */
export function swapRate(swap, fallback, want = MAX_SWAP) {
  const t = swap?.offers?.length ? takeEx(swap.offers, want) : null;
  return t ? want / t.chaos : fallback;
}
function takeEx(offers, want) {
  let left = want, chaos = 0, limit = 0;
  for (const [rate, stock] of offers) { const n = Math.min(left, stock); chaos += n / rate; left -= n; limit = rate; if (left <= 0) return { chaos, limit }; }
  return null;
}
/** Order for `want` Exalted that fills at once: a little worse than the list, the change comes back. */
export function swapOrder(swap, fallback, want) {
  const t = swap?.offers?.length ? takeEx(swap.offers, Math.ceil(want * 1.25)) ?? takeEx(swap.offers, want) : null;
  const safe = (t?.limit ?? fallback) * 0.985, chaos = up(want / safe), full = Math.max(want, down(chaos * safe));
  return { want: full, chaos, ratio: full / chaos, expect: Math.min(chaos, up(full / swapRate(swap, fallback, full))), gold: full * EX_FEE };
}

/** Exalted that still fit in the bag after `chaos` Chaos and `other` other slots. */
export const exaltedRoom = (chaos, have, other = 0) => Math.max(0, (BAG_SLOTS - Math.ceil(chaos / STACK) - other) * STACK - have);

/**
 * Plans one item. o: { buy, sell, swap, rate, chaos, have, gold, fee, cap, share }
 * Two ways to buy: 'instant' takes the cheap sellers now, 'bid' waits in line above the top buyer.
 */
export function planFlip(o) {
  const rate = swapRate(o.swap, o.rate), budget = (o.chaos + o.have / rate) * (o.share ?? 1), cap = Math.max(1, Math.floor(o.cap) || 1);
  const make = (qty, way) => {
    let ex, limit;
    if (way === 'instant') { const t = take(o.buy.asks, qty); if (!t) return null; ex = up(t.total); limit = t.limit; } else { if (!o.buy.bids.length) return null; limit = bidAbove(o.buy.bids[0][0]); ex = limit * qty; }
    const s = sellPlan(o.sell, qty), cost = ex / rate, swapEx = Math.max(0, Math.ceil(limit * qty) - o.have);
    const buyGold = swapEx * EX_FEE + qty * o.fee, gold = buyGold + s.chaos * CHAOS_FEE;
    return { way, qty, limit, ex, order: Math.ceil(limit * qty), cost, sell: s, swapEx, swapChaos: swapEx / rate, gold, profit: s.chaos - cost, gap: s.chaos / cost - 1, quickProfit: s.quick - cost, last: s.each / (limit / rate) - 1 };
  };
  const fits = (p) => p.cost <= budget + EPS && p.swapChaos <= o.chaos + EPS && p.gold <= o.gold;
  const biggest = (way, need) => { let best = null; for (let q = 1; q <= Math.min(cap, 500); q++) { const p = make(q, way); if (!p) break; if (fits(p) && p.last >= need && p.gap >= need && (!best || p.profit > best.profit)) best = p; } return best; };
  const instant = biggest('instant', GOOD) , bid = biggest('bid', GOOD);
  const pick = instant && (!bid || instant.profit >= bid.profit * 0.5) ? instant : bid ?? instant;
  if (pick) return { verdict: 'go', rate, ...pick, other: pick === instant ? bid : instant };
  const small = biggest('instant', THIN) ?? biggest('bid', THIN);
  if (small) return { verdict: 'small', rate, ...small };
  const one = make(1, 'instant') ?? make(1, 'bid');
  if (!one) return { verdict: 'empty', rate };
  return { verdict: Math.max(one.gap, make(1, 'bid')?.gap ?? -1) >= THIN ? 'short' : 'skip', rate, ...one };
}

/** Chaos-only flip: outbid the top chaos buyer, sell under the sellers. */
export function planChaos(sell, qty, fee) {
  if (!sell.bids.length || !sell.asks.length) return null;
  const cost = down(sell.bids[0][0] * qty) + 1, s = sellPlan(sell, qty);
  return { qty, cost, sell: s.chaos, profit: s.chaos - cost, gap: s.chaos / cost - 1, gold: qty * fee + s.chaos * CHAOS_FEE };
}

/** Rough profit for one round, sized to a tenth of what the slower side trades in an hour. */
export function estimate(row, money, fee, share = 1) {
  const cap = Math.max(1, Math.floor(Math.min(row.soldPerHour, row.boughtPerHour) * 0.1));
  const cost = row.ex / money.rate;
  const goldEach = row.ex * EX_FEE + (fee ?? 1000) + row.chaos * CHAOS_FEE;
  const qty = Math.max(0, Math.min(cap, Math.floor((money.chaos * share) / cost), Math.floor(money.gold / goldEach)));
  return { cap, qty, profit: qty * (row.chaos - cost), gold: qty * goldEach };
}
