import { planFlip, planChaos, estimate, swapRate, STACK } from './calc.js';
import { feeFor } from './fees.js';
import { profitOf, rank, learnedCap, ownResult } from './stats.js';
import { readScreen } from './read.js';
import { NAMES } from './glyphs.js';
import { toLists, outOfOrder } from './lists.js';
import * as S from './steps.js';

const $ = (id) => document.getElementById(id);
const num = (x) => Math.max(0, Number(x) || 0);
const n0 = (x) => Math.round(x).toLocaleString('en-US');
const n1 = (x) => (Math.round(x * 10) / 10).toLocaleString('en-US');
const n2 = (x) => (Math.round(x * 100) / 100).toLocaleString('en-US');
const pct = (x) => `${Math.round(x * 100)}%`;
const signed = (x) => `${x < 0 ? '−' : '+'}${n1(Math.abs(x))}`;
const count = (n, one) => `${n0(n)} ${one}${n === 1 ? '' : 's'}`;
const how = (m) => (m === 'chaos' ? 'Chaos only' : 'With Exalted');
const VIEWS = ['find', 'trade', 'trades', 'ratings'];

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
  s.items ??= {}; s.lists ??= {}; s.names ??= {}; s.rounds ??= []; s.settings ??= {}; s.settings.share ??= 0.667; s.other ??= 0;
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
  return Math.min(r ? estimate(r, state.money, 0).cap : 10, learned ?? Infinity);
};
const listsOf = (name) => ({ ...state.lists[name], swap: state.swap });
const liveRate = () => swapRate(state.swap, state.money.rate);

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

/* Find items */
const SORTS = {
  profit: (a, b) => b.e.profit - a.e.profit || b.r.lowGap - a.r.lowGap,
  gap: (a, b) => b.r.gap - a.r.gap,
  steady: (a, b) => Math.min(b.r.gap, b.r.lowGap) - Math.min(a.r.gap, a.r.lowGap),
};
function drawFind() {
  const mins = market ? Math.round((Date.now() - Date.parse(market.at)) / 60000) : 0;
  $('market-info').textContent = !market ? 'Press Refresh prices to read poe.ninja.' : `${market.league}, read ${mins < 1 ? 'just now' : mins < 120 ? `${mins} minutes ago` : `${Math.round(mins / 60)} hours ago`}. ${market.checked} items checked${market.failed ? `, ${market.failed} could not be read` : ''}. New prices at most every 5 minutes.`;
  const minGap = num($('min-gap').value), minSold = num($('min-sold').value), text = $('search').value.trim().toLowerCase(), m = { ...state.money, rate: liveRate(), chaos: state.money.chaos + state.money.have / liveRate() };
  const list = (market?.rows ?? [])
    .filter((r) => (text ? r.name.toLowerCase().includes(text) : Math.min(r.gap, r.lowGap) >= minGap && r.soldPerDay >= minSold))
    .map((r) => ({ r, e: estimate(r, m, feeOf(r.name), state.settings.share) })).sort(SORTS[$('sort').value]);
  $('sized').textContent = `Rough profit is worked out for ${n0(state.money.chaos)} chaos, ${n0(state.money.have)} Exalted and ${n0(state.money.gold)} gold. Paste a screenshot with your bag open to update that.`;
  $('rows').replaceChildren(...list.map(({ r, e }) => {
    const own = ownResult(state.trades, r.name);
    return el('tr', {}, cell(r.name), ...[n1(r.ex), r.chaos.toFixed(2), pct(r.gap), pct(r.lowGap), n0(r.soldPerDay)].map((x) => cell(x)),
      own ? el('td', { textContent: pct(own.pct), className: colour(own.pct) }, el('small', { textContent: count(own.trades, 'trade') })) : cell('New', 'soft'),
      e.qty ? el('td', { textContent: signed(e.profit), className: colour(e.profit) }, el('small', { textContent: `${count(e.qty, 'item')}, ${n0(e.gold)} gold${feeOf(r.name) === null ? ', fee guessed' : ''}` })) : el('td', {}, el('small', { textContent: 'Not enough chaos or gold for one' })),
      el('td', {}, button('Check', () => { pick(r.name); drawTrade(); location.hash = 'trade'; scrollTo(0, $('answer').offsetTop - 120); })));
  }));
  if (market && !list.length) $('rows').append(el('tr', {}, el('td', { colSpan: 9, textContent: 'Nothing fits. Try a smaller gap or fewer sold per day.' })));
}
async function refresh() {
  $('refresh').disabled = true; $('refresh').textContent = 'Reading poe.ninja...';
  try { market = (await api('/api/market', { method: 'POST' })).body; notice(); } catch (e) { notice(`Prices were not updated: ${e.message}`, null, true); }
  $('refresh').disabled = false; $('refresh').textContent = 'Refresh prices'; names(); drawFind(); drawTrade();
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
function edit(t) {
  editing = t; $('e-title').textContent = t ? 'Edit trade' : 'Add a finished trade';
  const v = t ?? { item: itemNow(), method: 'exalted', qty: '', cost: '', sold: '', gold: '', note: '' };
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

function fillMoney() { for (const k of ['chaos', 'have', 'gold', 'rate']) if (document.activeElement !== $(`m-${k}`)) $(`m-${k}`).value = Math.round(state.money[k] * 100) / 100; }
function fillAll() { fillMoney(); drawFind(); drawTrade(); drawTrades(); drawRatings(); }
function show() {
  const id = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'find';
  for (const v of VIEWS) $(v).hidden = v !== id;
  for (const a of document.querySelectorAll('nav a')) a.toggleAttribute('aria-current', a.hash === `#${id}`);
  if (id === 'trade') drawTrade();
}
for (const k of ['chaos', 'have', 'gold', 'rate']) $(`m-${k}`).onchange = (e) => { state.money[k] = num(e.target.value) || (k === 'rate' ? state.money.rate : 0); change(); };
$('item').onchange = () => { pick(itemNow()); drawTrade(); };
for (const k of ['cap', 'fee']) $(k).onchange = (e) => { const i = itemNow(); if (!i) return; const o = (state.items[i] ??= {}); if (e.target.value === '') delete o[k]; else o[k] = num(e.target.value); pick(i); change(); };
$('share').onchange = (e) => { state.settings.share = Number(e.target.value); change(); };
for (const id of ['min-gap', 'min-sold', 'sort', 'search']) $(id).oninput = drawFind;
$('by').oninput = drawRatings; $('refresh').onclick = refresh; $('add').onclick = () => edit(null);
$('money').onsubmit = (e) => e.preventDefault();
addEventListener('hashchange', show);

try {
  state = upgrade((await api('/api/state')).body); market = (await api('/api/market')).body;
  $('share').value = String(state.settings.share); names(); pick(state.rounds.at(-1)?.item ?? ''); fillAll(); show();
  refresh();
} catch (e) { notice(`Could not load your data: ${e.message}`, null, true); }
