// Turns a read screenshot into price lists that always mean the same thing.
export const EX = 'Exalted Orb', CH = 'Chaos Orb';
const round = (x) => Math.round(x * 1e4) / 1e4;

/**
 * item with Exalted: { kind: 'buy',  item, asks: [[Exalted each, items]], bids: [[Exalted each, items]] }
 * item with Chaos:   { kind: 'sell', item, asks: [[Chaos each, items]],   bids: [[Chaos each, items]] }
 * Exalted and Chaos: { kind: 'swap', offers: [[Exalted per Chaos, Exalted]] }
 * flipped is true when the two sides of the screen were the other way round.
 */
export function toLists(shot) {
  const { want, have } = shot, cur = (n) => n === EX || n === CH;
  if (!want || !have || want === have) return null;
  if (cur(want) && cur(have)) {
    const flipped = want !== EX, side = flipped ? shot.competing : shot.available;
    return { kind: 'swap', flipped, offers: side.map((r) => (flipped ? [round(r.have / r.want), Math.round(r.stock)] : [round(r.want / r.have), r.stock])) };
  }
  if (!cur(want) && !cur(have)) return null;
  const wantsItem = !cur(want), money = wantsItem ? have : want, item = wantsItem ? want : have;
  // The money side of a price is always "money for one item".
  const each = (r) => round(wantsItem ? r.have / r.want : r.want / r.have);
  const items = (rows) => rows.map((r) => [each(r), r.stock]), byMoney = (rows) => rows.map((r) => [each(r), Math.floor(r.stock / each(r) + 1e-9)]);
  const asks = items(wantsItem ? shot.available : shot.competing), bids = byMoney(wantsItem ? shot.competing : shot.available);
  return money === EX ? { kind: 'buy', item, flipped: !wantsItem, asks, bids } : { kind: 'sell', item, flipped: wantsItem, asks, bids };
}

/** True when a list is not in price order, which means a number was misread. */
export function outOfOrder(l) {
  const sorted = (rows, dir) => rows.every((r, i) => !i || dir * (r[0] - rows[i - 1][0]) >= -1e-6);
  return l.kind === 'swap' ? !sorted(l.offers, -1) : !(sorted(l.asks, 1) && sorted(l.bids, -1));
}
