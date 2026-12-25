// Works out the next order from what you hold right now, so half-filled orders fix themselves.
import { swapOrder, swapRate, sellPlan, exaltedRoom, bidAbove, MAX_SWAP, THIN, EX_FEE, CHAOS_FEE } from './calc.js';
export const FRESH_BUY = 6 * 60000, FRESH_SELL = 6 * 60000;
const fresh = (list, ms, now) => list && now - Date.parse(list.at) <= ms;

export const newRound = (item, way, target, at = new Date().toISOString()) => ({ id: globalThis.crypto.randomUUID(), item, way, target, bought: 0, sold: 0, costChaos: 0, soldChaos: 0, gold: 0, selling: null, bidding: null, startedAt: at });

/** Cheap sellers that still leave a profit: how many, and the highest price among them. */
export function affordable(buy, sell, rate, qty) {
  const each = sell ? sellPlan(sell, qty).each : Infinity; let n = 0, limit = 0;
  for (const [price, stock] of buy.asks) { if (each / (price / rate) - 1 < THIN * 1.5) break; const k = Math.min(stock, qty - n); if (k <= 0) break; n += k; limit = price; }
  return { n, limit };
}

/**
 * r = round, m = { chaos, have, gold, rate }, l = { buy, sell, swap }, fee, other = bag slots with other things
 * Returns { kind: 'show' | 'swap' | 'buy' | 'wait' | 'sell' | 'stop' | 'done', ... }
 */
export function nextStep(r, m, l, fee, now = Date.now(), other = 0) {
  const missing = r.target - r.bought, unsold = r.bought - r.sold;
  if (r.selling) {
    const s = r.selling, each = s.chaos / s.qty, cheaper = l.sell && Date.parse(l.sell.at) > Date.parse(s.at) ? l.sell.asks.filter(([p]) => p < each - 0.005).reduce((n, [, q]) => n + q, 0) : null;
    return { kind: 'wait', what: 'sell', ...s, cheaper, minutes: Math.round((now - Date.parse(s.at)) / 60000) };
  }
  if (r.bidding) return { kind: 'wait', what: 'buy', ...r.bidding, minutes: Math.round((now - Date.parse(r.bidding.at)) / 60000) };
  if (missing <= 0) {
    if (unsold <= 0) return { kind: 'done' };
    if (!fresh(l.sell, FRESH_SELL, now)) return { kind: 'show', screen: 'sell' };
    const s = sellPlan(l.sell, unsold);
    return { kind: 'sell', qty: unsold, chaos: s.chaos, ratio: s.each, quick: s.quick, ahead: s.ahead, gold: s.chaos * CHAOS_FEE };
  }
  if (r.way === 'chaos') {
    if (!fresh(l.sell, FRESH_BUY, now)) return { kind: 'show', screen: 'sell' };
    const top = l.sell.bids[0]?.[0] ?? 0, chaos = Math.min(Math.floor(top * missing + 1e-9) + 1, m.chaos);
    return { kind: 'buy', pay: 'chaos', qty: missing, order: chaos, ratio: chaos / missing, gold: missing * fee, waits: true };
  }
  if (!fresh(l.buy, FRESH_BUY, now)) return { kind: 'show', screen: 'buy' };
  const rate = swapRate(l.swap, m.rate);
  let n = missing, limit;
  if (r.way === 'bid') limit = bidAbove(l.buy.bids[0]?.[0] ?? l.buy.asks[0]?.[0] ?? 0);
  else { ({ n, limit } = affordable(l.buy, l.sell, rate, missing)); if (!n) return { kind: 'stop', why: 'price', cheapest: l.buy.asks[0]?.[0] ?? null }; }
  const can = Math.min(n, Math.floor(m.have / limit + 1e-9)), needAll = Math.ceil(limit * n) - m.have;
  // The chaos you pay frees some bag space too.
  const space = exaltedRoom(Math.max(0, m.chaos - Math.min(needAll, MAX_SWAP) / rate), m.have, other + 1), room = needAll <= space ? space : Math.min(MAX_SWAP, space);
  const buyStep = (q) => ({ kind: 'buy', pay: 'exalted', qty: q, order: Math.ceil(limit * q - 1e-9), ratio: limit, gold: q * fee, waits: r.way === 'bid', short: n < missing ? missing - n : 0 });
  if (needAll <= 0) return buyStep(n);
  // Cheap sellers go fast, so use what you already hold first. A waiting bid goes in as one order when it can.
  if (can > 0 && (r.way === 'instant' || room < Math.min(needAll, limit))) return buyStep(can);
  let want = Math.min(needAll, room);
  const affordEx = Math.floor(Math.max(0, m.chaos - 1) * rate * 0.985);
  want = Math.min(want, affordEx, Math.floor(Math.max(0, m.gold - n * fee) / EX_FEE));
  if (m.have + want < limit) return { kind: 'stop', why: m.gold - n * fee < (limit - m.have) * EX_FEE ? 'gold' : room + m.have < limit ? 'bag' : 'chaos' };
  if (!fresh(l.swap, FRESH_BUY * 2, now)) return { kind: 'show', screen: 'swap', want };
  return { kind: 'swap', ...swapOrder(l.swap, m.rate, want) };
}

/* What happened to the money and the round after an order. */
export function didSwap(m, got, paid) {
  const worth = m.rate > 0 ? m.have / m.rate : 0;
  m.have += got; m.chaos -= paid; m.gold = Math.max(0, m.gold - got * EX_FEE);
  if (got > 0 && worth + paid > 0) m.rate = m.have / (worth + paid);
}
/** An order that fills at once: got items for paid money. */
export function didBuy(r, m, got, paid, pay, fee) {
  if (pay === 'chaos') m.chaos -= paid; else m.have -= paid;
  m.gold = Math.max(0, m.gold - got * fee); book(r, m, got, paid, pay, fee);
}
function book(r, m, got, paid, pay, fee) {
  if (pay === 'chaos') r.costChaos += paid; else { r.costChaos += paid / m.rate; r.gold += paid * EX_FEE; }
  r.gold += got * fee; r.bought += got;
}
/** An order that waits in line: the money and the gold leave right away. */
export function placeBid(r, m, step, fee, at) {
  if (step.pay === 'chaos') m.chaos -= step.order; else m.have -= step.order;
  m.gold = Math.max(0, m.gold - step.qty * fee);
  r.bidding = { qty: step.qty, order: step.order, pay: step.pay, at };
}
/** The bid closed. Unfilled parts come back with their gold; after a cancel that gold is lost. */
export function endBid(r, m, got, paid, fee, cancelled) {
  const b = r.bidding, back = b.order - paid, open = b.qty - got;
  if (b.pay === 'chaos') m.chaos += back; else m.have += back;
  if (got) book(r, m, got, paid, b.pay, fee);
  if (cancelled) r.gold += open * fee; else m.gold += open * fee;
  r.bidding = null;
}
export function placeSale(r, m, qty, chaos, at) {
  m.gold = Math.max(0, m.gold - chaos * CHAOS_FEE); r.selling = { qty, chaos, at };
}
/** Sold some or all. What is left stays listed. */
export function didSell(r, m, qty, chaos) {
  const s = r.selling; m.chaos += chaos;
  r.sold += qty; r.soldChaos += chaos; r.gold += chaos * CHAOS_FEE;
  r.selling = qty < s.qty ? { ...s, qty: s.qty - qty, chaos: Math.max(0, s.chaos - chaos) } : null;
}
export function takeBack(r) { r.gold += r.selling.chaos * CHAOS_FEE; r.selling = null; }
export const toTrade = (r, at = new Date().toISOString()) => ({ id: r.id, item: r.item, method: r.way === 'chaos' ? 'chaos' : 'exalted', qty: r.sold, cost: Math.round(r.costChaos * 10) / 10, sold: r.soldChaos, gold: Math.round(r.gold), status: 'done', startedAt: r.startedAt, soldAt: at, note: '' });

/** Guesses how an order went from the bag before and after. Returns null when it doesn't add up. */
export function guess(step, before, bag, fee) {
  if (!bag || bag.unclear || bag.gold === null) return null;
  const dC = bag.chaos - before.chaos, dE = bag.exalted - before.have, dG = before.gold - bag.gold;
  if (step.kind === 'swap' && dE > 0 && dC < 0 && dE <= step.want && -dC <= step.chaos && Math.abs(dG - dE * EX_FEE) <= 1) return { got: dE, paid: -dC };
  if (step.kind === 'buy' && dG > 0 && dG % fee === 0) { const got = dG / fee, paid = step.pay === 'chaos' ? -dC : -dE; if (got <= step.qty && paid > 0 && paid <= step.order) return { got, paid }; }
  if (step.kind === 'wait' && step.what === 'sell' && dC > 0 && dC <= step.chaos) { const got = (dC * step.qty) / step.chaos; if (Math.abs(got - Math.round(got)) < 0.02) return { got: Math.round(got), paid: dC }; }
  return null;
}
