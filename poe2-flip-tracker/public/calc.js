// All the order maths in one place. Prices are per single item.
export const EX_FEE = 120;
export const CHAOS_FEE = 160;
const EPS = 1e-9;

/** Beat the top rival by a little: 1 Exalted, or 2% on pricier items. */
export const bidAbove = (top) => Math.floor(top) + Math.max(1, Math.round(top * 0.02));
/** Largest whole chaos total that is still cheaper than the first seller. */
export const askBelow = (ask, qty) => Math.max(0, Math.ceil(ask * qty - EPS) - 1);

/**
 * o: ex   = top rival buyer, in Exalted
 *    ask  = cheapest rival seller, in Chaos
 *    now  = what buyers pay right now, in Chaos
 *    rate = Exalted per Chaos; chaos/have/gold = what you hold; cap, fee
 */
export function plan(o, qty) {
  const bid = bidAbove(o.ex);
  const cost = bid * qty;
  const swapChaos = Math.ceil(Math.max(0, cost - o.have) / o.rate - EPS);
  const swapEx = Math.floor(swapChaos * o.rate + EPS);
  const sell = askBelow(o.ask, qty);
  const quick = Math.floor(o.now * qty + EPS);
  const worth = cost / o.rate;
  return {
    qty, bid, cost, swapChaos, swapEx, sell, quick, worth,
    profit: sell - worth,
    quickProfit: quick - worth,
    gap: sell / worth - 1,
    buyGold: swapEx * EX_FEE + qty * o.fee,
    gold: swapEx * EX_FEE + qty * o.fee + sell * CHAOS_FEE,
  };
}

export function planChaos(o, qty) {
  const cost = Math.floor(o.now * qty + EPS) + 1;
  const sell = askBelow(o.ask, qty);
  return { qty, cost, sell, profit: sell - cost, gap: sell / cost - 1, buyGold: qty * o.fee, gold: qty * o.fee + sell * CHAOS_FEE };
}

const biggest = (cap, make, fits) => {
  let best = null;
  for (let q = 1; q <= Math.min(cap, 500); q++) { const p = make(q); if (fits(p)) best = p; }
  return best;
};

export function calculate(o) {
  const cap = Math.max(1, Math.floor(o.cap) || 1);
  const viaEx = biggest(cap, (q) => plan(o, q), (p) => p.swapChaos <= o.chaos && p.gold <= o.gold);
  const viaChaos = biggest(cap, (q) => planChaos(o, q), (p) => p.cost <= o.chaos && p.gold <= o.gold);
  const shown = viaEx ?? plan(o, 1);
  const verdict = !viaEx ? 'short' : shown.gap >= 0.15 ? 'go' : shown.gap >= 0.08 ? 'small' : 'skip';
  return { verdict, ex: shown, affordable: !!viaEx, chaos: viaChaos };
}

/** Rough profit for one round from poe.ninja averages, sized to what the market can absorb. */
export function estimate(row, money, fee) {
  const cap = Math.max(1, Math.floor(Math.min(row.soldPerDay * 0.005, row.boughtPerDay * 0.02)));
  const cost = row.ex / money.rate;
  const goldEach = row.ex * EX_FEE + (fee ?? 1000) + row.chaos * CHAOS_FEE;
  const qty = Math.max(0, Math.min(cap, Math.floor(money.chaos / cost), Math.floor(money.gold / goldEach)));
  return { cap, qty, profit: qty * (row.chaos - cost), gold: qty * goldEach };
}
