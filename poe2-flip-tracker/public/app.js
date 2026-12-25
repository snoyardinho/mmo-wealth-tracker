import { planFlip, planChaos, estimate, swapRate, STACK } from './calc.js';
import { feeFor } from './fees.js';
import { profitOf, rank, learnedCap, ownResult } from './stats.js';
import { readScreen } from './read.js';
import { NAMES } from './glyphs.js';
import { toLists, outOfOrder } from './lists.js';
import * as S from './steps.js';
import * as G from './gold.js';
import * as P from './plan.js';

const $ = (id) => document.getElementById(id);
const num = (x) => Math.max(0, Number(x) || 0);
const n0 = (x) => Math.round(x).toLocaleString('en-US');
const n1 = (x) => (Math.round(x * 10) / 10).toLocaleString('en-US');
const n2 = (x) => (Math.round(x * 100) / 100).toLocaleString('en-US');
const pct = (x) => `${Math.round(x * 100)}%`;
const signed = (x) => `${x < 0 ? '−' : '+'}${n1(Math.abs(x))}`;
const count = (n, one) => `${n0(n)} ${one}${n === 1 ? '' : 's'}`;
const how = (m) => ({ chaos: 'Chaos only', divine: 'Chaos to Divine' })[m] ?? 'With Exalted';
const VIEWS = ['plan', 'find', 'trade', 'trades', 'ratings', 'gold'];

/** Small element builder. Text always goes in as text, never as HTML. */
function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return e;
}
const button = (text, onclick, className = '') => el('button', { type: 'button', textContent: text, onclick, className });
const say = (text, className = 'soft') => el('p', { className, textContent: text });
const colour = (x) => (x < 0 ? 'minus' : 'plus');
const cell = (text, className = '') => el('td', { textContent: text, className });
const now = () => new Date().toISOString();

let state, market = null, busy = false, queued = false, saveFailed = false;
const shown = new Map(); // round id -> the order on screen and the money before it, to compare with the next bag
let hints = new Map(); // round id -> what the bag says happened

function notice(text, undo, bad = false) { $('notice').textContent = text ?? ''; $('notice').hidden = !text; $('notice').className = bad ? 'bad' : ''; if (undo) $('notice').append(' ', button('Undo', () => { notice(); undo(); change(); })); }

async function api(url, options) {
  const r = await fetch(url, options), body = await r.json();
  if (!r.ok && r.status !== 409) throw new Error(body.error || `Error ${r.status}`);
  return { status: r.status, body };
}
/** Saves one at a time, always sending the newest state. */
async function save() {
  if (busy) { queued = true; return; }
  busy = true;
  try {
    do {
      queued = false;
      const { status, body } = await api('/api/state', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state) });
      if (status === 409) { state = upgrade(body); queued = false; notice('This was changed in another tab, so the newest version was loaded. Please repeat your last change.', null, true); fillAll(); } else { state.rev = body.rev; if (saveFailed) { saveFailed = false; notice(); } }
    } while (queued);
  } catch { saveFailed = true; notice('Not saved. Is the black program window still open? Your next change will try again.', null, true); }
  busy = false;
}
const change = () => { fillAll(); save(); };

/** Older data files have no rounds, lists or names yet. */
function upgrade(s) {
  s.gold ??= { items: [], omens: G.MEASURED.omens, regals: G.MEASURED.regals, tests: 3 };
  // Older data files stop at the second gold test. Add the third, unless it was typed in by hand.
  if (!s.gold.tests) { if (!s.gold.omens.some(([, got]) => got === 33726)) s.gold.omens = [...s.gold.omens, ...G.TEST_3]; s.gold.tests = 3; }
  s.items ??= {}; s.lists ??= {}; s.names ??= {}; s.rounds ??= []; s.settings ??= {}; s.settings.share ??= 0.667; s.settings.most ??= 4; s.settings.keep ??= 0; s.other ??= 0;
  for (const t of s.trades.filter((x) => x.status === 'buying' || x.status === 'selling')) {
    const r = { ...S.newRound(t.item, t.method === 'chaos' ? 'chaos' : 'bid', t.qty, t.startedAt ?? now()), id: t.id }, g = Math.min(t.gold, t.sold * 160);
    if (t.status === 'buying') r.bidding = { qty: t.qty, order: t.paid ?? Math.round(t.cost), pay: t.method === 'chaos' ? 'chaos' : 'exalted', at: t.startedAt ?? now() };
    else Object.assign(r, { bought: t.qty, costChaos: t.cost, gold: t.gold - g, selling: { qty: t.qty, chaos: t.sold, at: now() } });
    s.rounds.push(r);
  }
  s.trades = s.trades.filter((x) => x.status === 'done' || x.status === 'cancelled');
  return s;
}

const row = (name) => market?.rows.find((r) => r.name === name);
const feeOf = (name) => state.items[name]?.fee ?? feeFor(name);
const capOf = (name) => {
  const own = state.items[name]?.cap; if (own) return own;
  const r = row(name), learned = learnedCap(state.trades, name);
  return Math.min(r?.ex ? estimate(r, state.money, 0).cap : 10, learned ?? Infinity);
};
const listsOf = (name) => ({ ...state.lists[name], swap: state.swap });
const liveRate = () => swapRate(state.swap, state.money.rate);
const rates = () => (market?.hourly ? market.hourly : { exPerChaos: market?.exPerChaos ?? state.money.rate, chaosPerDivine: 25 });
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const COINS = { exalted: ['Exalted', 'Chaos'], divine: ['Chaos', 'Divine'] };

/* Reading screenshots */
async function pixels(file) {
  const bmp = await createImageBitmap(file), draw = (scale) => {
    const c = el('canvas', { width: Math.round(bmp.width * scale), height: Math.round(bmp.height * scale) }), g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, c.width, c.height); return g.getImageData(0, 0, c.width, c.height);
  };
  return { height: bmp.height, draw };
}
async function takePicture(file) {
  location.hash = 'trade'; $('read').textContent = 'Reading...';
  await new Promise((ok) => setTimeout(ok, 20));
  try {
    const p = await pixels(file); let shot = readScreen(p.draw(1), state.names);
    // The game scales its windows with the screen height, so bigger screens are shrunk to 1080 lines first.
    if (!shot.exchange && p.height !== 1080) { const again = readScreen(p.draw(1080 / p.height), state.names); if (again.exchange) shot = { ...again, scaled: true }; }
    await useShot(shot);
  } catch (e) { $('read').textContent = `That picture could not be read: ${e.message}`; }
}
async function useShot(shot) {
  const said = [];
  if (shot.lists && !(shot.want && shot.have)) {
    for (const side of ['want', 'have']) if (!shot[side]) {
      const other = shot[side === 'want' ? 'have' : 'want'], pic = shot[`${side}Pic`];
      if (!pic || !other) { $('read').textContent = 'The item names were not readable. Take the screenshot again with the whole exchange window visible.'; return; }
      const name = await askName(pic); if (!name) { $('read').textContent = 'Nothing saved, because the item has no name yet.'; return; }
      (state.names[name] ??= []).push(pic); shot[side] = name;
    }
  }
  // Shrunk pictures lose detail, so there the typed money stays and the numbers need a look.
  if (shot.scaled) said.push('Your screen is not 1080 lines high, so numbers can be misread. Compare them with the game and use Fix, and type your money yourself.'); else useBag(shot.bag, said);
  const l = shot.lists ? toLists(shot) : null;
  if (l) {
    const bad = shot.unclear.length || outOfOrder(l), at = now();
    if (l.kind === 'swap') { state.swap = { offers: l.offers, at }; said.unshift('Exalted for Chaos prices read.'); } else {
      (state.lists[l.item] ??= {})[l.kind] = { asks: l.asks, bids: l.bids, at }; pick(l.item);
      said.unshift(`${l.item}, ${l.kind === 'buy' ? 'buying with Exalted' : 'selling for Chaos'}: read.`);
      if (l.flipped) said.push(`Careful: on your screen the two sides are the other way round. For this trade set I Want to ${l.kind === 'buy' ? l.item : 'Chaos'}.`);
    }
    if (bad) said.push(`Check the numbers below${shot.unclear.length ? ` (${shot.unclear.join(', ')} was not clear)` : ''}, and use Fix if one is wrong.`);
  } else said.push(shot.exchange ? 'No price list on this one. Hold Alt while you take the screenshot.' : shot.bag ? 'The exchange window was not on this one.' : 'No exchange window found. Take a screenshot of the whole game.');
  $('read').textContent = said.join(' '); change();
}
/** Bag numbers replace the typed money, and are compared with the order that was on screen. */
function useBag(bag, said) {
  if (!bag) return;
  if (bag.unclear) { said.push('Some stack numbers in your bag were not clear, so your money was not changed.'); return; }
  if (!bag.chaos && !bag.exalted) { said.push('No Chaos or Exalted in the bag, so your money was not changed.'); return; }
  hints = new Map();
  for (const r of state.rounds) { const s = shown.get(r.id); const g = s && S.guess(s.step, s.money, bag, feeOf(r.item) ?? 0); if (g) { hints.set(r.id, { ...g, bag }); break; } }
  said.push(`Bag: ${n0(bag.chaos)} Chaos, ${n0(bag.exalted)} Exalted${bag.gold === null ? '' : `, ${n0(bag.gold)} gold`}.`);
  state.other = Math.max(0, bag.used - Math.ceil(bag.chaos / STACK) - Math.ceil(bag.exalted / STACK));
  if (!hints.size) setMoney(bag);
}
function setMoney(bag) { state.money.chaos = bag.chaos; state.money.have = bag.exalted; if (bag.gold !== null) state.money.gold = bag.gold; }
function askName(pic) {
  const g = $('w-pic').getContext('2d'), im = g.createImageData(158, 40), b = Uint8Array.from(atob(pic), (c) => c.charCodeAt(0));
  for (let k = 0; k < 158 * 40; k++) { const v = (b[k >> 3] >> (k & 7)) & 1 ? 235 : 12; im.data.set([v, v, v, 255], k * 4); }
  g.putImageData(im, 0, 0); // Suggest the chosen item only when the program has no picture of it yet.
  $('w-item').value = NAMES[itemNow()] || state.names[itemNow()] ? '' : itemNow();
  return new Promise((ok) => { $('who').returnValue = ''; $('who').onclose = () => ok($('who').returnValue === 'save' ? $('w-item').value.trim() : ''); $('who').showModal(); $('w-item').select(); });
}
addEventListener('paste', (e) => { const f = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'))?.getAsFile(); if (f) { e.preventDefault(); takePicture(f); } });
for (const t of ['dragover', 'dragleave', 'drop']) $('drop').addEventListener(t, (e) => { e.preventDefault(); $('drop').className = t === 'dragover' ? 'over' : ''; if (t === 'drop' && e.dataTransfer.files[0]) takePicture(e.dataTransfer.files[0]); });
$('file').onchange = (e) => { if (e.target.files[0]) takePicture(e.target.files[0]); e.target.value = ''; };

/* Plan */
function drawPlan() {
  $('p-most').value = String(state.settings.most); $('p-share').value = String(state.settings.share); if (document.activeElement !== $('p-keep')) $('p-keep').value = state.settings.keep;
  const skipped = Object.keys(state.items).filter((n) => state.items[n].skip);
  $('p-skipped').replaceChildren(...(skipped.length ? ['Skipped items, press one to bring it back: ', ...skipped.map((n) => button(n, () => skip(n, false), 'link'))] : []));
  const h = market?.hourly, clear = (title, text) => { $('p-title').textContent = title; $('p-why').textContent = text; for (const id of ['p-total', 'p-swap', 'p-rows']) $(id).replaceChildren(); $('p-table').hidden = true; $('p-note').textContent = ''; };
  if (!h) return clear('No hourly prices yet', `Press Refresh prices.${market?.hourlyError ? ` Last time: ${market.hourlyError}.` : ''} Find items still works with the daily averages.`);
  const m = state.money, total = m.chaos + m.have / h.exPerChaos, gold = Math.max(0, m.gold - state.settings.keep);
  const p = P.planRound(P.ways(market.rows, feeOf, (n) => learnedCap(state.trades, n) ?? Infinity).filter((c) => P.goodEnough(c) && !state.items[c.name]?.skip), { chaos: total, gold }, h, state.settings.most, state.settings.share);
  const have = `You have ${n0(m.chaos)} chaos, ${n0(m.have)} Exalted and ${n0(m.gold)} gold`;
  if (!p.lines.length) return clear('Nothing fits right now', `${have}. Farm some gold first, or type your money at the top if that is not right.`);
  $('p-title').textContent = `Next round: about ${signed(p.profit)} chaos`; $('p-table').hidden = false;
  $('p-why').textContent = `${have}. ${gold - p.gold < 5000 ? 'Gold is what stops a bigger round.' : total - p.cost < 10 ? 'Chaos is what stops a bigger round.' : 'The number of items, or how fast they trade, stops a bigger round.'}`;
  $('p-total').replaceChildren(...[['You put in', `${n0(p.cost)} chaos`], ['Profit', `${pct(p.profit / p.cost)}`], ['Gold for everything', n0(p.gold)], ['Chaos per 30k gold', n1((p.profit / p.gold) * P.PER)]].map(([a, b]) => el('div', {}, el('span', { textContent: a }), el('b', { textContent: b }))));
  const s = P.firstSwap(p.lines, m.have, h), parts = Math.ceil(s.want / P.BAG_PART);
  $('p-swap').replaceChildren(...(s.want ? [say(`First swap ${n0(s.chaos)} Chaos for ${n0(s.want)} Exalted in one order.${parts > 1 ? ` Collect it in ${parts} parts, because the bag holds about ${n0(P.BAG_PART)}.` : ''}`, 'good')] : []));
  $('p-rows').replaceChildren(...p.lines.map((l) => {
    const [pay, get] = COINS[l.way], lim = P.limitsFor(l, h), small = (t) => el('small', { textContent: t });
    return el('tr', {}, el('td', { textContent: l.name }, small(how(l.way === 'exalted' ? 'exalted' : 'divine'))),
      el('td', { textContent: `${n0(l.qty)} for ${n0(l.pay)} ${pay}` }, small(`${n2(l.pay / l.qty)} each`)), cell(`${n2(lim.pay)} ${pay}`),
      el('td', { textContent: `${n0(l.get)} ${get}` }, small(`${n2(l.get / l.qty)} each`)), cell(`${n2(lim.get)} ${get}`),
      el('td', { textContent: signed(l.profit), className: 'plus' }, small(`${pct(l.profit / l.cost)}, ${l.open} of ${l.hours} hours`)), cell(n0(l.gold)),
      el('td', {}, l.way === 'exalted' ? button('Check', () => check(l.name)) : button('It sold', () => edit(null, { item: l.name, method: 'divine', qty: l.qty, cost: l.pay, sold: Math.round(l.income * 10) / 10, gold: Math.round(l.gold), note: `${l.get} Divine` })), ' ', button('Skip', () => skip(l.name, true), 'link')));
  }));
  $('p-note').textContent = `Prices are real trades of the last ${h.hours} hours, up to ${clock(h.until)}. Look at the live list before every order: outside the two limits the profit is under 15%, so skip it. "3 of 8 hours" tells how often the gap was open. Items without a known gold fee are left out.`;
}
/** Skipped items stay out of the plan until they are brought back. */
function skip(name, on) { const o = (state.items[name] ??= {}); if (on) o.skip = true; else delete o.skip; change(); if (on) notice(`${name} stays out of the plan.`, () => { delete state.items[name].skip; }); }
function check(name) { pick(name); drawTrade(); location.hash = 'trade'; scrollTo(0, $('answer').offsetTop - 120); }

/* Find items */
const SORTS = {
  gold: (a, b) => (a.c.fee === null) - (b.c.fee === null) || b.per - a.per,
  profit: (a, b) => (b.l?.profit ?? -1) - (a.l?.profit ?? -1) || b.c.low - a.c.low,
  gap: (a, b) => b.c.gap - a.c.gap,
  steady: (a, b) => Math.min(b.c.gap, b.c.low) - Math.min(a.c.gap, a.c.low),
};
function drawFind() {
  const mins = market ? Math.round((Date.now() - Date.parse(market.at)) / 60000) : 0, h = market?.hourly, r = rates();
  $('market-info').textContent = !market ? 'Press Refresh prices to read the prices.' : `${market.league}, read ${mins < 1 ? 'just now' : mins < 120 ? `${mins} minutes ago` : `${Math.round(mins / 60)} hours ago`}. ${h ? `The game's own trades up to ${clock(h.until)}.` : `The game's hourly trades could not be read${market.hourlyError ? ` (${market.hourlyError})` : ''}, so these are poe.ninja's daily averages.`}${market.failed ? ` ${market.failed} items could not be read.` : ''} New prices at most every 5 minutes.`;
  const minGap = num($('min-gap').value), minSold = num($('min-sold').value), way = $('way').value, text = $('search').value.trim().toLowerCase(), chaos = (state.money.chaos + state.money.have / r.exPerChaos) * state.settings.share;
  const list = P.ways(market?.rows ?? [], feeOf, (n) => learnedCap(state.trades, n) ?? Infinity)
    .filter((c) => (!way || c.way === way) && (text ? c.name.toLowerCase().includes(text) : c.gap >= minGap && c.perHour >= minSold && (c.hours ? c.open / c.hours >= 0.75 : c.low >= minGap)))
    .map((c) => { const paid = { ...c, fee: c.fee ?? 1000 }; return { c, per: P.perGold(paid, r), l: P.biggest(paid, chaos, state.money.gold, r, -1) }; }).sort(SORTS[$('sort').value]).slice(0, 150);
  $('sized').textContent = `Rough profit is worked out for ${n0(state.money.chaos)} chaos, ${n0(state.money.have)} Exalted and ${n0(state.money.gold)} gold. Paste a screenshot with your bag open to update that.`;
  $('rows').replaceChildren(...list.map(({ c, per, l }) => {
    const own = ownResult(state.trades.filter((t) => t.method === c.way), c.name), [pay, get] = COINS[c.way];
    return el('tr', {}, el('td', { textContent: c.name }, el('small', { textContent: `${pay} to ${get}` })), cell(n2(c.buy)), cell(n2(c.sell)), cell(pct(c.gap)),
      el('td', { textContent: pct(c.low) }, el('small', { textContent: c.hours ? `open ${c.open} of ${c.hours} hours` : 'daily' })), cell(n0(c.perHour)), c.fee === null ? cell('Fee not known', 'soft') : cell(n1(per), colour(per)),
      own ? el('td', { textContent: pct(own.pct), className: colour(own.pct) }, el('small', { textContent: count(own.trades, 'trade') })) : cell('New', 'soft'),
      l ? el('td', { textContent: signed(l.profit), className: colour(l.profit) }, el('small', { textContent: `${count(l.qty, 'item')}, ${n0(l.gold)} gold${c.fee === null ? ', fee guessed' : ''}` })) : el('td', {}, el('small', { textContent: P.line(c, c.cap, r) ? 'Not enough chaos or gold' : 'Trades too little for 1 Divine' })),
      el('td', {}, c.way === 'exalted' ? button('Check', () => check(c.name)) : null));
  }));
  if (market && !list.length) $('rows').append(el('tr', {}, el('td', { colSpan: 10, textContent: 'Nothing fits. Try a smaller gap or fewer trades per hour.' })));
}
async function refresh() {
  for (const id of ['p-refresh', 'refresh', 'g-refresh']) { $(id).disabled = true; $(id).textContent = 'Reading prices...'; }
  try { market = (await api('/api/market', { method: 'POST' })).body; notice(); } catch (e) { notice(`Prices were not updated: ${e.message}`, null, true); }
  for (const id of ['p-refresh', 'refresh', 'g-refresh']) { $(id).disabled = false; $(id).textContent = 'Refresh prices'; }
  names(); drawPlan(); drawFind(); drawTrade(); drawGold();
}
function names() {
  const all = new Set([...(market?.rows ?? []).map((r) => r.name), ...Object.keys(state.lists), ...state.trades.map((t) => t.item)]);
  $('names').replaceChildren(...[...all].sort().map((value) => el('option', { value })));
}

/* Trade: plan */
const itemNow = () => $('item').value.trim();
function pick(name) { $('item').value = name; $('cap').value = name ? capOf(name) : ''; $('fee').value = (name && feeOf(name)) ?? ''; }
const ago = (at) => { const m = Math.round((Date.now() - Date.parse(at)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : 'over an hour ago'; };
const SCREENS = (item) => ({ buy: [item, 'Exalted'], sell: ['Chaos', item], swap: ['Exalted', 'Chaos'] });
const screenText = (k, item) => { const [a, b] = SCREENS(item)[k]; return `I Want ${a}, I Have ${b}`; };

function drawTrade() { drawRounds(); drawAnswer(); drawLists(); }
function drawAnswer() {
  const item = itemNow(), box = $('answer'), l = item ? listsOf(item) : {}, fee = item ? feeOf(item) : null, m = state.money;
  const put = (title, text, ...more) => box.replaceChildren(el('h2', { textContent: title }), say(text), ...more.filter(Boolean));
  if (!item) return put('Pick an item', 'Press Check on Find items, or paste a screenshot and the item fills in by itself.');
  const need = ['buy', 'sell'].filter((k) => !l[k]), old = ['buy', 'sell', 'swap'].filter((k) => l[k] && Date.now() - Date.parse(l[k].at) > S.FRESH_BUY);
  if (need.length) return put(need.length === 2 ? 'Paste 2 screenshots' : 'Paste 1 more screenshot', `Hold Alt with ${need.map((k) => screenText(k, item)).join('. Then ')}. A third one with ${screenText('swap')} makes the plan exact.`);
  if (fee === null) return put('Type the gold fee', 'It is the number above Place Order in game when you ask for 1.');
  const p = planFlip({ ...l, ...m, fee, cap: num($('cap').value) || 1, share: state.settings.share });
  const tip = old.length ? el('p', { className: 'tip', textContent: `Some prices are older than 6 minutes. Paste again: ${old.map((k) => screenText(k, item)).join('. Then ')}.` }) : null;
  if (p.verdict === 'empty') return put('Nobody is selling this right now', 'Try another item.', tip);
  if (p.verdict === 'skip') return put('Skip this one', `The gap is only ${pct(p.gap)}. Look for 15% or more.`, tip);
  if (p.verdict === 'short') return put('Not enough for one', `One costs about ${n1(p.cost)} chaos and ${n0(p.gold)} gold for the whole round.`, tip);
  const start = (way, qty) => () => { state.rounds.push(S.newRound(item, way, qty)); state.items[item] = { ...state.items[item] }; change(); scrollTo(0, 0); };
  const line = (x) => (x.way === 'instant' ? `Buy ${n0(x.qty)} right away for up to ${n2(x.limit)} Exalted each` : `Wait in line for ${n0(x.qty)} at ${n0(x.limit)} Exalted each`);
  const running = state.rounds.some((r) => r.item === item);
  put(`${p.verdict === 'go' ? 'Good' : 'Thin'}: about ${signed(p.profit)} chaos (${pct(p.gap)})`, `${line(p)}, then sell for ${n0(p.sell.chaos)} chaos. ${p.sell.quick ? `Selling to the waiting buyers instead: ${signed(p.quickProfit)}.` : ''}`,
    el('div', { className: 'order' }, ...[['You put in', `${n1(p.cost)} chaos`], ['You get', `${n0(p.sell.chaos)} chaos`], ['Gold for everything', n0(p.gold)]].map(([a, b]) => el('div', {}, el('span', { textContent: a }), el('b', { textContent: b })))),
    tip, el('div', { className: 'buttons' }, button(running ? 'Start another round' : p.way === 'instant' ? 'Start: buy right away' : 'Start: wait in line', start(p.way, p.qty), p.verdict === 'go' ? 'main' : ''),
      p.other ? button(`${line(p.other)} (${signed(p.other.profit)})`, start(p.other.way, p.other.qty)) : null));
  const c = planChaos(l.sell, p.qty, fee);
  if (c && c.gap >= 0.08 && c.cost <= m.chaos && c.gold <= m.gold) box.append(el('div', { className: 'buttons' }, button(`Chaos only: ${n0(c.qty)} for ${n0(c.cost)}, sell for ${n0(c.sell)} (${signed(c.profit)}, ${n0(c.gold)} gold)`, start('chaos', c.qty))));
}

/* Trade: price lists */
function drawLists() {
  const item = itemNow(), l = item ? listsOf(item) : { swap: state.swap };
  const box = (k, title, columns, rows) => el('div', { className: 'panel' }, el('h3', {}, title, button(l[k] ? 'Fix' : 'Type it', () => typeList(k, item))),
    l[k] ? el('p', { className: Date.now() - Date.parse(l[k].at) > S.FRESH_BUY ? 'old' : 'soft', textContent: `Read ${ago(l[k].at)}` }) : say(`Not read yet. ${screenText(k, item || 'the item')}.`),
    l[k] ? el('table', {}, el('thead', {}, el('tr', {}, ...columns.map((c) => el('th', { textContent: c })))), el('tbody', {}, ...rows(l[k]).slice(0, 6).map((r) => el('tr', {}, ...r.map((x) => cell(x)))))) : null);
  const both = (x) => Array.from({ length: Math.max(x.asks.length, x.bids.length) }, (_, i) => [...(x.asks[i] ?? ['', '']), ...(x.bids[i] ?? ['', ''])].map((v) => (v === '' ? '' : n2(v))));
  $('lists').replaceChildren(...(item ? [box('buy', 'Buy with Exalted', ['Sellers', 'Amount', 'Buyers', 'Amount'], both), box('sell', 'Sell for Chaos', ['Sellers', 'Amount', 'Buyers', 'Amount'], both)] : []), box('swap', 'Exalted for 1 Chaos', ['Exalted', 'Amount'], (x) => x.offers.map((r) => r.map(n2))));
}
function typeList(k, item) {
  const cur = k === 'swap' ? state.swap : state.lists[item]?.[k], text = (rows) => (rows ?? []).map((r) => r.join(' ')).join('\n');
  $('t-title').textContent = k === 'swap' ? 'Exalted for Chaos' : `${item}: ${k === 'buy' ? 'buy with Exalted' : 'sell for Chaos'}`;
  $('t-help').textContent = `One line each: price, space, amount of items. Best price first.${k === 'swap' ? ' Here the amount is in Exalted.' : ''}`;
  $('t-a').textContent = k === 'swap' ? 'Available Trades' : 'Sellers'; $('t-b').textContent = 'Buyers'; $('t-bbox').hidden = k === 'swap';
  $('t-asks').value = text(k === 'swap' ? cur?.offers : cur?.asks); $('t-bids').value = text(cur?.bids);
  const rows = (id) => $(id).value.split('\n').map((s) => s.trim().split(/\s+/).map((x) => Number(x.replaceAll(',', '')))).filter((r) => r[0] > 0).map((r) => [r[0], r[1] > 0 ? r[1] : 1]);
  $('type').returnValue = ''; $('type').onclose = () => {
    if ($('type').returnValue !== 'save') return;
    if (k === 'swap') { const offers = rows('t-asks'); if (offers.length) state.swap = { offers, at: now() }; } else (state.lists[item] ??= {})[k] = { asks: rows('t-asks'), bids: rows('t-bids'), at: now() };
    change();
  }; $('type').showModal();
}

/* Trade: running rounds */
const field = (label, value, id) => el('label', {}, label, el('input', { type: 'number', min: 0, value, id }));
function drawRounds() {
  for (const id of shown.keys()) if (!state.rounds.some((r) => r.id === id)) shown.delete(id);
  $('rounds').replaceChildren(...state.rounds.map((r) => {
    const fee = feeOf(r.item) ?? 0, step = S.nextStep(r, state.money, listsOf(r.item), fee, Date.now(), state.other), box = el('div', { className: 'panel round' });
    if (['swap', 'buy', 'wait'].includes(step.kind)) shown.set(r.id, { step, money: { ...state.money } });
    const id = (k) => `${k}-${r.id}`, val = (k) => num($(id(k)).value), act = (f) => () => { hints.delete(r.id); shown.delete(r.id); f(); change(); };
    const done = [r.bought ? `${n0(r.bought)} of ${n0(r.target)} bought` : `Buying ${n0(r.target)}`, r.sold ? `${n0(r.sold)} sold for ${n0(r.soldChaos)}` : null, r.costChaos ? `cost ${n1(r.costChaos)} chaos` : null].filter(Boolean).join(', ');
    const order = (want, have, ratio, gold) => el('div', { className: 'order' }, ...[['I Want', want], ['I Have', have], ['Grey ratio', ratio], ['Gold', n0(gold)]].map(([a, b]) => el('div', {}, el('span', { textContent: a }), el('b', { textContent: b }))));
    const head = (title) => box.append(el('div', { className: 'head' }, el('div', {}, el('h2', { textContent: title }), say(`${r.item}. ${done}.`)), button('Remove', () => { const i = state.rounds.indexOf(r); state.rounds.splice(i, 1); change(); notice(`Removed the round with ${r.item}.`, () => state.rounds.splice(i, 0, r)); }, 'link')));
    const line = (...k) => box.append(el('div', { className: 'buttons' }, ...k));
    const hint = hints.get(r.id);
    const agree = (text, f) => hint && box.append(el('div', { className: 'good' }, text, ' ', button("That's right", act(() => { f(); setMoney(hint.bag); }), 'main')));
    const finishWith = (text) => button(text, act(() => { r.target = r.bought; if (!r.bought) state.rounds.splice(state.rounds.indexOf(r), 1); }));

    if (step.kind === 'show') {
      head('Paste a screenshot'); box.append(say(`Set ${screenText(step.screen, r.item)}, hold Alt, take the screenshot and press Ctrl+V.${step.screen === 'swap' ? '' : ' Prices move fast, so the next order needs a fresh list.'}`));
      if (step.screen === 'swap') line(button('Use my usual rate instead', act(() => { state.swap = { offers: [[state.money.rate * 0.96, 1e6]], at: now() }; })));
    } else if (step.kind === 'swap') {
      head(`Swap Chaos for Exalted`); box.append(order(`${n0(step.want)} Exalted`, `${n0(step.chaos)} Chaos`, `${n2(step.ratio)} : 1`, step.gold), say(`It should fill right away and cost about ${n0(step.expect)}. The change comes back.`));
      agree(`Your bag says you got ${n0(hint?.got)} Exalted for ${n0(hint?.paid)} Chaos.`, () => S.didSwap(state.money, hint.got, hint.paid));
      line(field('Got Exalted', step.want, id('got')), field('Paid Chaos', step.expect, id('paid')), button('Done', act(() => S.didSwap(state.money, val('got'), val('paid'))), hint ? '' : 'main'));
    } else if (step.kind === 'buy') {
      const pay = step.pay === 'chaos' ? 'Chaos' : 'Exalted';
      head(step.waits ? 'Place the buy order' : 'Buy right away'); box.append(order(`${n0(step.qty)} × ${r.item}`, `${n0(step.order)} ${pay}`, `1 : ${n2(step.ratio)}`, step.gold));
      if (step.short) box.append(say(`Only ${n0(step.qty)} are cheap enough right now. We look again for the other ${n0(step.short)} after this.`, 'tip'));
      if (step.waits) line(button('I placed it', act(() => S.placeBid(r, state.money, step, fee, now())), 'main')); else {
        agree(`Your bag says you got ${n0(hint?.got)} for ${n0(hint?.paid)} ${pay}.`, () => S.didBuy(r, state.money, hint.got, hint.paid, step.pay, fee));
        line(field('Got', step.qty, id('got')), field(`Paid ${pay}`, step.order, id('paid')), button('Done', act(() => S.didBuy(r, state.money, val('got'), val('paid'), step.pay, fee)), hint ? '' : 'main'), finishWith(r.bought ? `Stop buying, sell the ${n0(r.bought)}` : 'Not worth it any more'));
      }
    } else if (step.kind === 'wait' && step.what === 'buy') {
      const pay = step.pay === 'chaos' ? 'Chaos' : 'Exalted';
      head(`Waiting to buy ${n0(step.qty)}`); box.append(say(`Listed ${ago(step.at)} for ${n0(step.order)} ${pay} (1 : ${n2(step.order / step.qty)}). Run a map and check back.`));
      line(field('Got', step.qty, id('got')), field(`Paid ${pay}`, step.order, id('paid')), button('It closed', act(() => S.endBid(r, state.money, Math.min(val('got'), step.qty), Math.min(val('paid'), step.order), fee, false)), 'main'), button('I cancelled it, nothing filled', act(() => S.endBid(r, state.money, 0, 0, fee, true))));
    } else if (step.kind === 'sell') {
      head('Sell'); box.append(order(`${n0(step.chaos)} Chaos`, `${n0(step.qty)} × ${r.item}`, `${n2(step.ratio)} : 1`, step.gold), say(`${step.ahead ? `${n0(step.ahead)} cheaper than yours, they go first.` : 'You are first in line.'}${step.quick ? ` To sell right now, ask ${n0(step.quick)} instead.` : ''}`));
      line(field('I asked for', step.chaos, id('ask')), button('I listed it', act(() => S.placeSale(r, state.money, step.qty, val('ask'), now())), 'main'));
    } else if (step.kind === 'wait') {
      head(`Waiting to sell ${n0(step.qty)}`); box.append(say(`Listed ${ago(step.at)} for ${n0(step.chaos)} Chaos (${n2(step.chaos / step.qty)} : 1). You can start another trade meanwhile.`));
      if (step.cheaper) box.append(say(`${n0(step.cheaper)} are cheaper than yours now.${step.cheaper > step.qty * 2 ? ' Think about taking it back and asking less. The gold for the listing is lost then.' : ''}`, 'tip'));
      else if (step.minutes >= 30) box.append(say(`It has been ${n0(step.minutes)} minutes. Paste ${screenText('sell', r.item)} to see if someone went below you.`, 'tip'));
      agree(`Your bag says ${n0(hint?.got)} sold for ${n0(hint?.paid)} Chaos.`, () => sold(r, hint.got, hint.paid));
      line(field('Sold', step.qty, id('got')), field('for Chaos', step.chaos, id('paid')), button('Sold', act(() => sold(r, Math.min(val('got'), step.qty), val('paid'))), hint ? '' : 'main'), button('I took it back', act(() => S.takeBack(r))));
    } else if (step.kind === 'stop') {
      const why = { price: step.cheapest ? `The cheap ones are gone. The next costs ${n2(step.cheapest)} Exalted, too much for a good profit.` : 'Nobody is selling right now.', gold: 'Not enough gold for the next swap. Run a few maps first.', bag: 'Your bag is too full for the Exalted. Put something in your stash and paste again.', chaos: 'Not enough chaos left for one more.' }[step.why];
      head('Stop here'); box.append(say(why));
      line(finishWith(r.bought ? `Sell the ${n0(r.bought)} I have` : 'Close this round'), step.why === 'price' ? button('Wait in line instead', act(() => { r.way = 'bid'; })) : null);
    }
    return box;
  }));
}
function sold(r, qty, chaos) {
  S.didSell(r, state.money, qty, chaos);
  if (r.selling || r.sold < r.bought || r.bought < r.target) return;
  const t = S.toTrade(r); state.trades.push(t); state.rounds.splice(state.rounds.indexOf(r), 1);
  notice(`Finished ${t.qty} × ${t.item}: ${signed(profitOf(t))} chaos, ${pct(profitOf(t) / t.cost)} profit.`);
}

/* Trades */
function drawTrades() {
  const since = state.start?.at, counted = state.trades.filter((t) => t.status === 'done' && (!since || (t.soldAt ?? '') >= since)), profit = counted.reduce((s, t) => s + profitOf(t), 0), cost = counted.reduce((s, t) => s + t.cost, 0);
  $('total').textContent = `${signed(profit)} chaos from ${count(counted.length, 'trade')}${cost ? ` (${pct(profit / cost)})` : ''}${since ? `, counted since ${new Date(since).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} when you had ${n0(state.start.chaos)} chaos` : ''}. You have ${n0(state.money.chaos)} chaos and ${n0(state.money.have)} Exalted (about ${n1(state.money.have / liveRate())} chaos).`;
  $('done').replaceChildren(...[...state.trades].reverse().map((t) => { const ok = t.status === 'done', p = profitOf(t); return el('tr', {},
    el('td', { textContent: t.item }, t.note ? el('small', { textContent: t.note }) : null), ...[how(t.method), n0(t.qty), ok ? n1(t.cost) : '', ok ? n0(t.sold) : 'Cancelled'].map((x) => cell(x)),
    cell(ok ? signed(p) : '', colour(p)), cell(ok && t.cost ? pct(p / t.cost) : '', colour(p)), cell(n0(t.gold)),
    el('td', {}, el('div', { className: 'buttons', style: 'margin:0;justify-content:end;flex-wrap:nowrap' }, button('Edit', () => edit(t)), button('Delete', () => { const at = state.trades.indexOf(t); state.trades.splice(at, 1); change(); notice(`Deleted ${t.qty} × ${t.item}.`, () => state.trades.splice(at, 0, t)); })))); }));
}
$('fresh').onclick = () => { const old = state.start; state.start = { at: now(), chaos: state.money.chaos }; change(); notice(`Counting from now, starting with ${n0(state.money.chaos)} chaos. Older trades stay in the list and in the ratings.`, () => { state.start = old; }); };
let editing = null;
function edit(t, start) {
  editing = t; $('e-title').textContent = t ? 'Edit trade' : 'Add a finished trade';
  const v = t ?? start ?? { item: itemNow(), method: 'exalted', qty: '', cost: '', sold: '', gold: '', note: '' };
  for (const k of ['item', 'method', 'qty', 'cost', 'sold', 'gold', 'note']) $(`e-${k}`).value = v[k];
  $('edit').returnValue = ''; $('edit').showModal();
}
$('edit').onclose = () => {
  if ($('edit').returnValue !== 'save') return;
  const v = { item: $('e-item').value.trim(), method: $('e-method').value, note: $('e-note').value.trim() };
  for (const k of ['qty', 'cost', 'sold', 'gold']) v[k] = num($(`e-${k}`).value);
  if (editing) Object.assign(editing, v); else state.trades.push({ id: crypto.randomUUID(), ...v, status: 'done', startedAt: null, soldAt: now() });
  change();
};

/* Ratings */
function drawRatings() {
  const by = $('by').value, groups = rank(state.trades, by).filter((g) => g.trades), best = groups.find((g) => g.proven && g.profit > 0), next = groups.filter((g) => !g.proven).sort((a, b) => b.perTrade - a.perTrade)[0], top = Math.max(0.01, ...groups.map((g) => g.returnPct));
  $('lead').textContent = best ? `Best proven item: ${best.item}` : 'No proven item yet';
  $('lead2').textContent = `${best ? `${pct(best.returnPct)} profit on the chaos you put in, ${signed(best.perTrade)} chaos per trade.` : 'Finish 3 trades with the same item and it shows up here.'}${next && next.perTrade > (best?.perTrade ?? 0) ? ` ${next.item} earns more per trade (${signed(next.perTrade)}) but only has ${count(next.trades, 'trade')} so far.` : ''}`;
  $('ranking').replaceChildren(...groups.map((g) => el('tr', {}, el('td', {}, g.item, ' ', el('span', { className: `badge ${g.proven ? 'ok' : 'warn'}`, textContent: g.proven ? 'Proven' : 'Still testing' })), cell(how(g.method)),
    el('td', {}, el('div', { className: 'meter' }, el('i', { style: `width:${Math.max(2, (g.returnPct / top) * 90)}px` }), el('b', { className: colour(g.returnPct), textContent: pct(g.returnPct) }))),
    cell(g.trades), cell(signed(g.perTrade), colour(g.perTrade)), cell(n1(g.perGold)), cell(g.minutes === null ? 'Not timed' : `${n0(g.minutes)} min`), cell(signed(g.profit), colour(g.profit)))));
}

/* Gold */
const round50 = (x) => (Number.isFinite(x) ? n0(Math.ceil(x / 50) * 50) : 'never');
function goldNow() {
  const last = (k) => market?.vendor?.[k]?.at(-1)?.chaos, value = G.goldPerChaos(state.trades);
  const omen = G.priceNow(state.gold.omenPrice, last('omen')) ?? { chaos: 6 / 11, from: 'usual' }, regal = G.priceNow(state.gold.regalPrice, last('regal')) ?? { chaos: 1 / 16, from: 'usual' };
  const omenCost = G.costInGold(omen.chaos, G.OMEN_FEE, value.value), regalCost = G.costInGold(regal.chaos, G.REGAL_FEE, value.value);
  return { value, omen, regal, omenCost, regalCost, lim: G.limits(state.gold, omenCost, regalCost) };
}
const ADVICE = { omen: ['Sell with 1 Omen', 'ok'], 'regal-omen': ['Regal, then 1 Omen', 'ok'], regal: ['Regal, then sell normally', 'warn'], sell: ['Sell normally, no Omen', ''] };
function drawGold() {
  const g = goldNow(), { lim } = g, days = market?.vendor?.omen ?? [], old = days.slice(0, -1), usual = old.reduce((s, d) => s + d.chaos, 0) / old.length;
  const move = old.length ? g.omen.chaos / usual - 1 : 0;
  $('g-title').textContent = `Use an Omen on rares worth ${round50(lim.good)} gold or more`;
  $('g-why').textContent = `Omens are ${Math.abs(move) < 0.08 ? 'at their usual price' : move > 0 ? `${pct(move)} more expensive than in the last days, so only better items are worth it` : `${pct(-move)} cheaper than in the last days, so more items are worth it`}.`;
  $('g-rules').replaceChildren(...[['Blue items: Regal, then Omen', `from ${round50(lim.blueOmen)}`], ['Rares: 1 Omen', `from ${round50(lim.good)}`], ['Safest', `from ${round50(lim.safe)}`], ['Everything cheaper', 'sell normally']].map(([a, b]) => el('div', {}, el('span', { textContent: a }), el('b', { textContent: b }))));
  for (const k of ['omen', 'regal']) if (document.activeElement !== $(`g-${k}`)) $(`g-${k}`).value = Math.round(100 / g[k].chaos) / 100;
  const from = { typed: 'the price you typed, used for 2 hours', average: 'the poe.ninja average for today', usual: 'the last price I know, press Refresh prices' };
  $('g-price').textContent = `Omen: ${from[g.omen.from]}. Regal: ${from[g.regal.from]}. One Omen costs you ${n0(g.omenCost)} gold in total, one Regal ${n0(g.regalCost)}. This counts 1 chaos as ${n0(g.value.value)} gold${g.value.trades ? `, which is what your ${n0(g.value.trades)} trades really used to earn 1 chaos` : ''}.`;

  const items = state.gold.items;
  $('g-items').replaceChildren(...items.map((i) => {
    const normal = i.after || i.price, low = i.sold && i.sold < normal, [text, kind] = i.sold ? (low ? ['Buy it back, sell without an Omen', 'warn'] : ['Done', 'ok']) : ADVICE[G.advise(i, lim)];
    const box = (k, label) => el('input', { type: 'number', min: 0, value: i[k] || '', ariaLabel: `${label}, ${i.item}`, style: 'width:110px', onchange: (e) => { i[k] = num(e.target.value); change(); } });
    return el('tr', {}, el('td', { textContent: i.item }, el('small', { textContent: i.blue ? 'Blue' : 'Yellow or unique' })), cell(n0(i.price)), el('td', {}, i.blue ? box('after', 'After Regal') : ''), el('td', {}, box('sold', 'Sold with Omen')),
      cell(i.sold ? `x${n2(i.sold / normal)}` : '', i.sold ? (low ? 'minus' : 'plus') : ''), el('td', {}, el('span', { className: `badge ${kind}`, textContent: text })),
      el('td', {}, button('Remove', () => { const at = items.indexOf(i); items.splice(at, 1); change(); notice(`Removed ${i.item}.`, () => state.gold.items.splice(at, 0, i)); }, 'link')));
  }));
  if (!items.length) $('g-items').append(el('tr', {}, el('td', { colSpan: 7, className: 'soft', textContent: 'Add the items you collected with their vendor price. You see right away what to do with each one.' })));
  const r = G.batchResult(items, g.omen.chaos, g.regal.chaos, g.value.value);
  $('g-result').replaceChildren(...(r.omens ? [el('div', { className: 'order' }, ...[['Extra gold', `${r.extra < 0 ? '−' : '+'}${n0(Math.abs(r.extra))}`], ['Omens and Regals cost', `${n1(r.chaos)} chaos`], ['Gold for each chaos', n0(r.perChaos)], ['Worth it above', n0(g.value.value)]].map(([a, b]) => el('div', {}, el('span', { textContent: a }), el('b', { textContent: b })))),
    say(`${r.profit >= 0 ? 'In profit' : 'Not in profit yet'}: after trading with that gold you would be at about ${signed(r.profit)} chaos. Low results count at the normal price, because you buy those back.`, r.profit >= 0 ? 'good' : 'tip'),
    el('div', { className: 'buttons' }, button('Finish and learn from these', finishGold, 'main'))] : []));

  const row = (per, mark) => { const c = G.costInGold(1 / per, G.OMEN_FEE, g.value.value), l = G.limits(state.gold, c, g.regalCost); return el('tr', {}, el('td', { textContent: n2(per) }, mark ? el('small', { textContent: 'Now' }) : null), ...[n0(c), round50(l.good), round50(l.safe), round50(l.blueOmen)].map((x) => cell(x))); };
  const mine = 1 / g.omen.chaos;
  $('g-table').replaceChildren(...[[mine, true], ...[4, 3, 2.5, 2, 1.5, 1, 0.75, 0.5].filter((x) => Math.abs(x / mine - 1) > 0.07).map((x) => [x, false])].sort((a, b) => b[0] - a[0]).map((x) => row(...x)));
  $('g-note').textContent = `Based on ${count(state.gold.omens.length, 'Omen sale')} and ${count(state.gold.regals.length, 'Regal')} you measured. "From" means an 80% chance to end in profit over 10 items, "safe" means 95%. One Omen per item: a second one gives the same price again.`;
}
function finishGold() {
  const before = structuredClone(state.gold), sold = state.gold.items.filter((i) => i.sold);
  state.gold.omens = [...state.gold.omens, ...sold.map((i) => [i.after || i.price, i.sold])];
  state.gold.regals = [...state.gold.regals, ...sold.filter((i) => i.blue && i.after).map((i) => [i.price, i.after])];
  state.gold.items = state.gold.items.filter((i) => !i.sold); change();
  notice(`Learned from ${count(sold.length, 'sale')}. The limits above now use them too.`, () => { state.gold = before; });
}
$('g-add').onsubmit = (e) => {
  e.preventDefault(); const price = num($('g-gold').value); if (!price) return;
  state.gold.items.push({ item: $('g-item').value.trim() || 'Item', blue: $('g-kind').value === 'blue', price, after: 0, sold: 0 });
  $('g-item').value = $('g-gold').value = ''; $('g-item').focus(); change();
};
for (const k of ['omen', 'regal']) $(`g-${k}`).onchange = (e) => { const v = num(e.target.value); if (v) state.gold[`${k}Price`] = { perChaos: v, at: now() }; else delete state.gold[`${k}Price`]; e.target.blur(); change(); };

function fillMoney() { for (const k of ['chaos', 'have', 'gold', 'rate']) if (document.activeElement !== $(`m-${k}`)) $(`m-${k}`).value = Math.round(state.money[k] * 100) / 100; }
function fillAll() { fillMoney(); drawPlan(); drawFind(); drawTrade(); drawTrades(); drawRatings(); drawGold(); }
function show() {
  const id = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'plan';
  for (const v of VIEWS) $(v).hidden = v !== id;
  for (const a of document.querySelectorAll('nav a')) a.toggleAttribute('aria-current', a.hash === `#${id}`);
  if (id === 'trade') drawTrade();
}
for (const k of ['chaos', 'have', 'gold', 'rate']) $(`m-${k}`).onchange = (e) => { state.money[k] = num(e.target.value) || (k === 'rate' ? state.money.rate : 0); change(); };
$('item').onchange = () => { pick(itemNow()); drawTrade(); };
for (const k of ['cap', 'fee']) $(k).onchange = (e) => { const i = itemNow(); if (!i) return; const o = (state.items[i] ??= {}); if (e.target.value === '') delete o[k]; else o[k] = num(e.target.value); pick(i); change(); };
for (const id of ['share', 'p-share']) $(id).onchange = (e) => { state.settings.share = Number(e.target.value); $('share').value = e.target.value; change(); };
$('p-most').onchange = (e) => { state.settings.most = Number(e.target.value); change(); }; $('p-keep').onchange = (e) => { state.settings.keep = num(e.target.value); e.target.blur(); change(); };
for (const id of ['min-gap', 'min-sold', 'sort', 'way', 'search']) $(id).oninput = drawFind;
$('by').oninput = drawRatings; $('refresh').onclick = refresh; $('p-refresh').onclick = refresh; $('g-refresh').onclick = refresh; $('add').onclick = () => edit(null);
$('money').onsubmit = (e) => e.preventDefault();
addEventListener('hashchange', show);

try {
  state = upgrade((await api('/api/state')).body); market = (await api('/api/market')).body;
  $('share').value = String(state.settings.share); names(); pick(state.rounds.at(-1)?.item ?? ''); fillAll(); show();
  refresh();
} catch (e) { notice(`Could not load your data: ${e.message}`, null, true); }
