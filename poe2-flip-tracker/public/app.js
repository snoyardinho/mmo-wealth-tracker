import { calculate, estimate, bidAbove, CHAOS_FEE } from './calc.js';
import { feeFor } from './fees.js';
import { profitOf, rank } from './stats.js';

const $ = (id) => document.getElementById(id);
const num = (x) => Math.max(0, Number(x) || 0);
const n0 = (x) => Math.round(x).toLocaleString('en-US');
const n1 = (x) => (Math.round(x * 10) / 10).toLocaleString('en-US');
const pct = (x) => `${Math.round(x * 100)}%`;
const signed = (x) => `${x < 0 ? '−' : '+'}${n1(Math.abs(x))}`;
const how = (m) => (m === 'chaos' ? 'Chaos only' : 'With Exalted');
const phrase = (m) => (m === 'chaos' ? 'chaos only' : 'bought with Exalted');
const VIEWS = ['find', 'calc', 'trades', 'focus'];

/** Small element builder. Text always goes in as text, never as HTML. */
function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter((k) => k !== null && k !== undefined));
  return e;
}
const button = (text, onclick, className = '') => el('button', { type: 'button', textContent: text, onclick, className });
const profitCell = (p) => el('td', { textContent: signed(p), className: p < 0 ? 'minus' : 'plus' });

let state, market = null, current = '', busy = false, queued = false, saveFailed = false;

function notice(text) { $('notice').textContent = text ?? ''; $('notice').hidden = !text; }

async function api(url, options) {
  const r = await fetch(url, options);
  const body = await r.json();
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
      if (status === 409) { state = body; queued = false; notice('This was changed in another tab, so the newest version was loaded. Please repeat your last change.'); fillAll(); } else { state.rev = body.rev; if (saveFailed) { saveFailed = false; notice(); } }
    } while (queued);
  } catch { saveFailed = true; notice('Not saved. Is the black program window still open? Your next change will try again.'); }
  busy = false;
}

const row = (name) => market?.rows.find((r) => r.name === name);
const itemOf = (name) => state.items[name] ?? {};
const itemFee = (name) => itemOf(name).fee ?? feeFor(name);

/* Find items */
function drawFind() {
  const mins = market ? Math.round((Date.now() - Date.parse(market.at)) / 60000) : 0;
  $('market-info').textContent = !market ? 'Press Refresh prices to read poe.ninja.' : `${market.league}, read ${mins < 1 ? 'just now' : mins < 120 ? `${mins} minutes ago` : `${Math.round(mins / 60)} hours ago`}. ${market.checked} items checked${market.failed ? `, ${market.failed} could not be read` : ''}. New prices at most every 5 minutes.`;
  const minGap = num($('min-gap').value), minSold = num($('min-sold').value), text = $('search').value.trim().toLowerCase();
  const list = (market?.rows ?? [])
    .filter((r) => (text ? r.name.toLowerCase().includes(text) : Math.min(r.gap, r.lowGap) >= minGap && r.soldPerDay >= minSold))
    .map((r) => ({ r, e: estimate(r, state.money, itemFee(r.name)) }))
    .sort((a, b) => b.e.profit - a.e.profit || b.r.lowGap - a.r.lowGap);
  const mine = new Map();
  for (const t of state.trades) if (t.status === 'done') mine.set(t.item, (mine.get(t.item) ?? 0) + profitOf(t));
  $('rows').replaceChildren(...list.map(({ r, e }) => el('tr', {},
    el('td', { textContent: r.name }, mine.has(r.name) ? el('small', { textContent: `You made ${signed(mine.get(r.name))} chaos` }) : null),
    ...[n1(r.ex), r.chaos.toFixed(2), pct(r.gap), pct(r.lowGap), n0(r.soldPerDay)].map((x) => el('td', { textContent: x })),
    e.qty ? el('td', { textContent: signed(e.profit), className: e.profit > 0 ? 'plus' : 'minus' }, el('small', { textContent: `${e.qty} ${e.qty === 1 ? 'item' : 'items'}, ${n0(e.gold)} gold${itemFee(r.name) === null ? ', fee guessed' : ''}` })) : el('td', {}, el('small', { textContent: 'Not enough chaos or gold for one' })),
    el('td', {}, button('Check', () => { choose(r.name); location.hash = 'calc'; })))));
  if (market && !list.length) $('rows').append(el('tr', {}, el('td', { colSpan: 8, textContent: 'Nothing matches. Try a smaller gap or fewer sold per day.' })));
}

async function refresh() {
  $('refresh').disabled = true; $('refresh').textContent = 'Reading poe.ninja…';
  try { market = (await api('/api/market', { method: 'POST' })).body; notice(); names(); } catch (e) { notice(`Could not refresh: ${e.message}.${market ? ' Showing the last prices.' : ''}`); }
  $('refresh').disabled = false; $('refresh').textContent = 'Refresh prices';
  drawFind(); hint();
}
function names() {
  const all = new Set([...(market?.rows ?? []).map((r) => r.name), ...Object.keys(state.items), ...state.trades.map((t) => t.item)]);
  $('names').replaceChildren(...[...all].sort().map((value) => el('option', { value })));
}

/* Calculator */
function choose(name) {
  current = name; const i = itemOf(name), r = row(name);
  $('c-item').value = name;
  for (const k of ['ex', 'ask', 'now']) $(`c-${k}`).value = i[k] ?? '';
  $('c-cap').value = i.cap ?? (r ? estimate(r, state.money, 0).cap : 5);
  $('c-fee').value = itemFee(name) ?? '';
  hint(); answer();
}
function hint() {
  const r = row(current), at = itemOf(current).at, parts = [];
  if (r) parts.push(`poe.ninja average: ${n1(r.ex)} Exalted, ${r.chaos.toFixed(2)} Chaos.`);
  if (at) parts.push(`You typed these prices ${new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}.`);
  if (current && itemFee(current) === null) parts.push('The gold fee is unknown. Read it above Place Order in game.');
  $('c-hint').textContent = parts.join(' ');
}
const card = (title, want, have, small) => el('div', { className: 'card' }, el('span', { textContent: title }), el('span', { textContent: 'I want' }), el('b', { textContent: want }), el('span', { textContent: 'I have' }), el('b', { textContent: have }), el('small', { textContent: small }));

function answer() {
  const box = $('answer'), i = itemOf(current), fee = itemFee(current), m = state.money;
  box.className = '';
  const say = (t, s) => box.replaceChildren(el('div', { className: 'say', textContent: t }), el('p', { className: 'soft', textContent: s }));
  if (!current) return say('Pick an item', 'Type a name, or press Check on the Find items page.');
  if (!(i.ex > 0 && i.ask > 0 && i.now > 0 && m.rate > 0)) return say('Type the 3 live prices', 'The exact orders appear here.');
  if (fee === null) return say('Type the gold fee', 'It is the number above Place Order in game when you ask for 1.');
  const cap = num($('c-cap').value) || 1, r = calculate({ ...m, ...i, cap, fee }), p = r.ex;
  const title = { go: `Go: about ${signed(p.profit)} chaos`, small: `Small: about ${signed(p.profit)} chaos`, skip: 'Skip this one', short: 'Not enough for one' }[r.verdict];
  say(title, r.verdict === 'short' ? `One needs ${n0(p.swapChaos)} chaos and ${n0(p.gold)} gold.` : `Gap ${pct(p.gap)}. Gold for the whole round: ${n0(p.gold)}. Selling right away instead: ${n0(p.quick)} chaos (${signed(p.quickProfit)}).${p.qty < cap ? ` You can afford ${p.qty} right now.` : ''}`);
  if (r.verdict === 'go') box.className = 'go';
  if (r.affordable) {
    box.append(el('div', { className: 'cards' },
      p.swapChaos ? card('1. Swap', `${n0(p.swapEx)} Exalted`, `${n0(p.swapChaos)} Chaos`, 'Only at this ratio or better') : null,
      card('2. Buy', `${p.qty} × ${current}`, `${n0(p.cost)} Exalted`, `Grey ratio must say 1 : ${bidAbove(i.ex)}`),
      card('3. Sell', `${n0(p.sell)} Chaos`, `${p.qty} × ${current}`, 'Check the list again first')),
    el('div', { className: 'buttons' }, button('I placed the buy order', () => begin('exalted', p), r.verdict === 'go' ? 'main' : '')));
  }
  const c = r.chaos;
  if (c && c.profit > 0) box.append(el('div', { className: 'buttons' }, el('span', { textContent: `Chaos only: buy ${c.qty} for ${n0(c.cost)}, sell for ${n0(c.sell)}. ${signed(c.profit)} for ${n0(c.gold)} gold.` }), button('I placed this one', () => begin('chaos', c))));
}

function begin(method, p) {
  const m = state.money;
  if (method === 'exalted') { m.chaos -= p.swapChaos; m.have += p.swapEx - p.cost; } else m.chaos -= p.cost;
  m.gold -= p.buyGold;
  state.trades.push({ id: crypto.randomUUID(), item: current, method, qty: p.qty, cost: method === 'exalted' ? Math.round(p.worth * 10) / 10 : p.cost, paid: p.cost, sold: p.sell, gold: p.gold, status: 'buying', startedAt: new Date().toISOString(), soldAt: null, note: '' });
  fillAll(); save(); location.hash = 'trades';
}

/* Trades */
const saleGold = (t) => Math.min(t.gold, t.sold * CHAOS_FEE);
function finish(t, sold) {
  state.money.chaos += sold; state.money.gold = Math.max(0, state.money.gold - sold * CHAOS_FEE);
  t.gold = Math.round(t.gold - saleGold(t) + sold * CHAOS_FEE);
  Object.assign(t, { sold, status: 'done', soldAt: new Date().toISOString() });
}
function cancel(t) {
  if (t.paid) state.money[t.method === 'chaos' ? 'chaos' : 'have'] += t.paid;
  t.gold = Math.round(t.gold - saleGold(t)); // the sale never happened, the rest is lost
  Object.assign(t, { sold: 0, status: 'cancelled', soldAt: new Date().toISOString() });
}
function drawTrades() {
  const done = state.trades.filter((t) => t.status === 'done'), open = state.trades.filter((t) => t.status === 'buying' || t.status === 'selling');
  $('total').textContent = `${signed(done.reduce((s, t) => s + profitOf(t), 0))} chaos from ${done.length} finished trades, for ${n0(state.trades.filter((t) => t.status === 'done' || t.status === 'cancelled').reduce((s, t) => s + t.gold, 0))} gold.`;
  $('open').replaceChildren(...open.map((t) => {
    const sold = el('input', { type: 'number', min: 0, value: t.sold, id: `sold-${t.id}` });
    const act = (f) => () => { f(); fillAll(); save(); };
    return el('div', { className: 'trade' }, el('strong', { textContent: `${t.qty} × ${t.item}` }),
      el('p', { className: 'soft', textContent: `${t.status === 'buying' ? 'Waiting to buy' : 'Waiting to sell'}. ${how(t.method)}, cost about ${n1(t.cost)} chaos.${t.note ? ` ${t.note}.` : ''}` }),
      el('div', { className: 'buttons' },
        t.status === 'buying' ? button('They arrived', act(() => { t.status = 'selling'; }), 'main') : null,
        el('label', {}, 'Sold for', sold, 'chaos'), button('Sold', act(() => finish(t, num(sold.value))), t.status === 'selling' ? 'main' : ''),
        t.status === 'buying' ? button('Cancelled, nothing filled', act(() => cancel(t))) : null, button('Edit', () => edit(t))));
  }));
  if (!open.length) $('open').append(el('p', { className: 'soft', textContent: 'No open orders.' }));
  $('done').replaceChildren(...state.trades.filter((t) => t.status === 'done' || t.status === 'cancelled').reverse().map((t) => el('tr', {},
    el('td', { textContent: t.item }, t.note ? el('small', { textContent: t.note }) : null),
    ...[how(t.method), n0(t.qty), t.status === 'done' ? n1(t.cost) : '', t.status === 'done' ? n0(t.sold) : 'Cancelled'].map((x) => el('td', { textContent: x })),
    t.status === 'done' ? profitCell(profitOf(t)) : el('td'), el('td', { textContent: n0(t.gold) }),
    el('td', {}, el('div', { className: 'buttons', style: 'margin:0;justify-content:end' }, button('Edit', () => edit(t)), button('Delete', () => remove(t)))))));
}
function remove(t) {
  const at = state.trades.indexOf(t); state.trades.splice(at, 1); fillAll(); save();
  notice(`Deleted ${t.qty} × ${t.item}. `);
  $('notice').append(button('Undo', () => { state.trades.splice(at, 0, t); notice(); fillAll(); save(); }));
}
let editing = null;
function edit(t) {
  editing = t; $('e-title').textContent = t ? 'Edit trade' : 'Add a finished trade';
  const v = t ?? { item: current, method: 'exalted', qty: '', cost: '', sold: '', gold: '', note: '' };
  for (const k of ['item', 'method', 'qty', 'cost', 'sold', 'gold', 'note']) $(`e-${k}`).value = v[k];
  $('edit').returnValue = ''; $('edit').showModal();
}
$('edit').onclose = () => {
  if ($('edit').returnValue !== 'save') return;
  const v = { item: $('e-item').value.trim(), method: $('e-method').value, note: $('e-note').value.trim() };
  for (const k of ['qty', 'cost', 'sold', 'gold']) v[k] = num($(`e-${k}`).value);
  if (editing) Object.assign(editing, v); else state.trades.push({ id: crypto.randomUUID(), ...v, status: 'done', startedAt: null, soldAt: null });
  fillAll(); save();
};

/* Focus */
function drawFocus() {
  const by = $('by').value, groups = rank(state.trades, by), best = groups.find((g) => g.proven && g.profit > 0), done = state.trades.filter((t) => t.status === 'done');
  $('lead').textContent = best ? `Focus on ${best.item}, ${phrase(best.method)}` : 'Not enough finished trades yet';
  const next = groups.find((g) => !g.proven && g.trades && g.returnPct > (best?.returnPct ?? 0));
  $('lead2').textContent = best ? `It made ${pct(best.returnPct)} profit on the chaos you put in, ${signed(best.perTrade)} chaos per trade over ${best.trades} trades.${next ? ` ${next.item}, ${phrase(next.method)}, looks even better but only has ${next.trades} finished.` : ''}` : 'Finish 3 trades with the same item and it shows up here.';
  const last = done.slice(-14), top = Math.max(1, ...last.map((t) => Math.abs(profitOf(t))));
  $('bars').setAttribute('aria-label', `Profit of your last ${last.length} trades: ${last.map((t) => signed(profitOf(t))).join(', ')}`);
  $('bars').replaceChildren(...last.map((t) => { const p = profitOf(t); return el('div', { className: p < 0 ? 'loss' : t.method, title: `${t.qty} × ${t.item}` }, signed(p), el('i', { style: `height:${(Math.abs(p) / top) * 70}%` }), el('small', { textContent: t.method === 'chaos' ? 'Chaos' : 'Exalted' })); }));
  $('ranking').replaceChildren(...groups.map((g) => el('tr', {}, el('td', { textContent: g.item }, g.proven ? null : el('small', { textContent: 'Too few trades to be sure' })),
    el('td', { textContent: how(g.method) }), el('td', { textContent: g.trades }), el('td', { textContent: pct(g.returnPct) }), profitCell(g.profit), profitCell(g.perTrade),
    ...[n1(g.perGold), g.minutes === null ? 'Not timed' : `${n0(g.minutes)} min`].map((x) => el('td', { textContent: x })))));
}

function fillMoney() { for (const k of ['chaos', 'have', 'gold', 'rate']) if (document.activeElement !== $(`m-${k}`)) $(`m-${k}`).value = Math.round(state.money[k] * 100) / 100; }
function fillAll() { fillMoney(); drawFind(); hint(); answer(); drawTrades(); drawFocus(); }
function show() {
  const id = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'find';
  for (const v of VIEWS) $(v).hidden = v !== id;
  for (const a of document.querySelectorAll('nav a')) a.toggleAttribute('aria-current', a.hash === `#${id}`);
  scrollTo(0, 0);
}

for (const k of ['chaos', 'have', 'gold', 'rate']) $(`m-${k}`).oninput = (e) => { state.money[k] = num(e.target.value); drawFind(); answer(); save(); };
for (const k of ['ex', 'ask', 'now', 'cap', 'fee']) $(`c-${k}`).oninput = (e) => {
  if (!current) return;
  const i = (state.items[current] ??= {});
  if (e.target.value === '') delete i[k]; else i[k] = num(e.target.value);
  if (['ex', 'ask', 'now'].includes(k)) i.at = new Date().toISOString();
  hint(); answer(); save();
};
$('c-item').onchange = (e) => choose(e.target.value.trim());
for (const f of ['money', 'prices']) $(f).onsubmit = (e) => e.preventDefault();
for (const id of ['min-gap', 'min-sold', 'search']) $(id).oninput = drawFind;
$('by').oninput = drawFocus;
$('refresh').onclick = refresh;
$('add').onclick = () => edit(null);
addEventListener('hashchange', show);

try {
  state = (await api('/api/state')).body;
  market = (await api('/api/market')).body;
  names(); choose(Object.keys(state.items)[0] ?? ''); fillAll(); show(); refresh();
} catch (e) { notice(`Could not start: ${e.message}`); }
