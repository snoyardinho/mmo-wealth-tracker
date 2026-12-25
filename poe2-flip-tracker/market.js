// Reads poe.ninja's PoE2 economy pages and the game's hourly trades, and finds items that sell for more than they cost.
// poe.ninja's volumes are Divine per HOUR (checked against the game's own numbers on 2026-12-25).
const TYPES = ['Currency', 'Fragments', 'Abyss', 'UncutGems', 'LineageSupportGems', 'Essences', 'SoulCores', 'Idols', 'Runes', 'Ritual', 'Expedition', 'Delirium', 'Breach', 'Verisium'];
const MIN_OVERVIEW_VOLUME = 60; // Divine per hour over all pairs
const MIN_PAIR_VOLUME = 20; // Divine per hour in each of the two pairs
const HEADERS = { 'User-Agent': 'poe2-flip-tracker/0.1 (local personal tool)', Accept: 'application/json' };

export class Ninja {
  constructor(base = 'https://poe.ninja') { this.base = base; }
  async get(path) {
    for (let i = 0; ; i++) {
      try {
        const r = await fetch(this.base + path, { headers: HEADERS, signal: AbortSignal.timeout(20000) });
        if (r.ok) return await r.json();
        const e = new Error(`poe.ninja answered ${r.status}`);
        e.final = r.status < 500 && r.status !== 429;
        throw e;
      } catch (e) {
        if (i >= 2 || e.final) throw e;
        await new Promise((ok) => setTimeout(ok, 1000 * (i + 1)));
      }
    }
  }
}

async function pool(jobs, size, run) {
  const out = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < jobs.length) { const i = next++; try { out[i] = await run(jobs[i]); } catch { out[i] = null; } }
  }));
  return out;
}

const byDay = (pair) => new Map((pair?.history ?? []).map((h) => [h.timestamp.slice(0, 10), { rate: h.rate, volume: h.volumePrimaryValue || 0 }]));

/** Turns one item's pair history into a finder row, or null when it can't be compared. */
export function toRow(item, pairs, divine, type) {
  const pick = (id) => byDay(pairs.find((p) => p.id === id));
  const ex = pick('exalted'), ch = pick('chaos');
  const days = [...divine.ex.keys()].filter((d) => divine.ch.has(d)).sort().slice(-3);
  if (days.length < 2 || !days.every((d) => ex.get(d)?.rate && ch.get(d)?.rate)) return null;
  const history = days.map((d) => {
    const exPerChaos = divine.ex.get(d).rate / divine.ch.get(d).rate;
    return { day: d, ex: ex.get(d).rate, chaos: ch.get(d).rate, gap: ch.get(d).rate / (ex.get(d).rate / exPerChaos) - 1 };
  });
  // The newest day is still filling up, so volumes come from the last full day.
  const full = days[days.length - 2];
  if (Math.min(ex.get(full).volume, ch.get(full).volume) < MIN_PAIR_VOLUME) return null;
  const last = history[history.length - 1];
  return {
    name: item.name, type, ex: last.ex, chaos: last.chaos, gap: last.gap,
    lowGap: Math.min(...history.map((h) => h.gap)), history,
    boughtPerHour: Math.round((ex.get(full).volume * divine.ex.get(full).rate) / ex.get(full).rate),
    soldPerHour: Math.round((ch.get(full).volume * divine.ch.get(full).rate) / ch.get(full).rate),
  };
}

/** Chaos for one, for the last days, newest last. Days without a chaos price use the Exalted one. */
export function chaosPrices(pairs, divine) {
  const ch = byDay(pairs.find((p) => p.id === 'chaos')), ex = byDay(pairs.find((p) => p.id === 'exalted'));
  return [...divine.ex.keys()].filter((d) => divine.ch.has(d)).sort().slice(-4)
    .map((d) => ({ day: d, chaos: ch.get(d)?.rate || (ex.get(d)?.rate ?? 0) / (divine.ex.get(d).rate / divine.ch.get(d).rate) })).filter((x) => x.chaos > 0);
}

/** Puts the game's hourly prices over poe.ninja's daily ones. Items only one side knows stay in the list. */
export function mergeHourly(rows, hourly) {
  const all = new Map(rows.map((r) => [r.name, r]));
  for (const h of hourly?.rows ?? []) {
    const r = all.get(h.name) ?? { name: h.name, type: null }, e = h.exalted;
    if (e) Object.assign(r, { ex: e.buy, chaos: e.sell, gap: e.gap, lowGap: e.low, boughtPerHour: e.perHour, soldPerHour: e.perHour, exalted: e });
    if (h.divine) r.divine = h.divine;
    all.set(h.name, r);
  }
  return [...all.values()];
}

export async function loadMarket(ninja, hours) {
  const leagues = await ninja.get('/poe2/api/economy/leagues');
  const league = leagues[0]?.id;
  if (!league) throw new Error('poe.ninja sent no league');
  const early = hours?.load(league).then((value) => ({ value }), (error) => ({ error }));
  const q = `league=${encodeURIComponent(league)}`;
  const api = '/poe2/api/economy/exchange/current';
  const details = (type, id) => ninja.get(`${api}/details?${q}&type=${type}&id=${encodeURIComponent(id)}`);
  const div = await details('Currency', 'divine-orb');
  const divine = { ex: byDay(div.pairs.find((p) => p.id === 'exalted')), ch: byDay(div.pairs.find((p) => p.id === 'chaos')) };
  const overviews = await pool(TYPES, 4, (t) => ninja.get(`${api}/overview?${q}&type=${t}`));
  const missed = TYPES.filter((_, i) => !overviews[i]);
  if (missed.length === TYPES.length) throw new Error('poe.ninja sent no items');
  const jobs = overviews.flatMap((o, i) => {
    if (!o) return [];
    const items = new Map(o.items.map((x) => [x.id, x]));
    return o.lines
      .filter((l) => (l.volumePrimaryValue ?? 0) >= MIN_OVERVIEW_VOLUME && items.has(l.id) && !['divine', 'exalted', 'chaos'].includes(l.id))
      .map((l) => ({ type: TYPES[i], item: items.get(l.id) }));
  });
  const [omen, regal] = await Promise.all([['Ritual', 'omen-of-bartering'], ['Currency', 'regal-orb']]
    .map(([type, id]) => details(type, id).then((d) => chaosPrices(d.pairs ?? [], divine)).catch(() => [])));
  const got = await pool(jobs, 5, (j) => details(j.type, j.item.detailsId));
  const failed = got.filter((x) => !x).length;
  if (jobs.length && failed === jobs.length) throw new Error('poe.ninja sent no prices');
  const rows = got.map((d, i) => d && toRow(jobs[i].item, d.pairs ?? [], divine, jobs[i].type)).filter(Boolean);
  const h = await early, hourly = h?.value ? { until: h.value.until, hours: h.value.hours, exPerChaos: h.value.exPerChaos, chaosPerDivine: h.value.chaosPerDivine } : null;
  const day = [...divine.ex.keys()].filter((d) => divine.ch.has(d)).sort().pop();
  return { league, at: new Date().toISOString(), exPerChaos: hourly?.exPerChaos ?? divine.ex.get(day).rate / divine.ch.get(day).rate, hourly, hourlyError: h?.error?.message ?? null, checked: jobs.length, failed: failed + missed.length, rows: mergeHourly(rows, h?.value), vendor: { omen, regal } };
}
