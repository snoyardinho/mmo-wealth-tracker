export const profitOf = (t) => (t.status === 'done' ? t.sold - t.cost : 0);
export const minutesOf = (t) => (t.startedAt && t.soldAt ? Math.max(0, (Date.parse(t.soldAt) - Date.parse(t.startedAt)) / 60000) : null);
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** One line per item and method. Cancelled orders count only as wasted gold. */
export function focus(trades) {
  const groups = new Map();
  for (const t of trades) {
    if (t.status !== 'done' && t.status !== 'cancelled') continue;
    const key = `${t.item}|${t.method}`;
    if (!groups.has(key)) groups.set(key, { item: t.item, method: t.method, trades: 0, cancelled: 0, profit: 0, cost: 0, gold: 0, best: null, minutes: [] });
    const g = groups.get(key);
    g.gold += t.gold || 0;
    if (t.status === 'cancelled') { g.cancelled++; continue; }
    const p = profitOf(t);
    g.trades++; g.profit += p; g.cost += t.cost;
    g.best = g.best === null ? p : Math.max(g.best, p);
    const m = minutesOf(t); if (m !== null) g.minutes.push(m);
  }
  return [...groups.values()].map(({ minutes, ...g }) => ({
    ...g,
    perTrade: g.trades ? g.profit / g.trades : 0,
    perGold: g.gold ? (g.profit / g.gold) * 30000 : 0,
    returnPct: g.cost ? g.profit / g.cost : 0,
    minutes: median(minutes),
    proven: g.trades >= 3,
  }));
}

export const sorters = {
  returnPct: (a, b) => b.returnPct - a.returnPct,
  perTrade: (a, b) => b.perTrade - a.perTrade,
  perGold: (a, b) => b.perGold - a.perGold,
  profit: (a, b) => b.profit - a.profit,
};
export const rank = (trades, by = 'returnPct') => focus(trades).sort((a, b) => b.proven - a.proven || sorters[by](a, b));
