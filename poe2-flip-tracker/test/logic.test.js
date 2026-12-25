import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { estimate, askBelow, planFlip, sellPlan, swapOrder, exaltedRoom } from '../public/calc.js';
import * as S from '../public/steps.js';
import { feeFor } from '../public/fees.js';
import { rank, focus, learnedCap, ownResult } from '../public/stats.js';
import { toRow, mergeHourly } from '../market.js';
import { digest, hourlyRows } from '../hourly.js';
import * as P from '../public/plan.js';
import { Store } from '../store.js';

const seed = JSON.parse(fs.readFileSync(new URL('../seed/flips.json', import.meta.url)));
const at = new Date().toISOString(), KING = 'An Audience with the King';
// Real lists from 2026-12-25, 04:13.
const king = { buy: { asks: [[153, 14], [167, 9]], bids: [[136, 41]], at }, sell: { asks: [[14.33, 3], [14.5, 2], [15, 62]], bids: [[13.5, 36], [13, 73]], at }, swap: { offers: [[13, 650], [12.9, 516], [12.8, 3482]], at } };

test('sell price stays just under the first big group', () => {
  assert.equal(askBelow(5, 10), 49); assert.equal(askBelow(9.9, 5), 49);
  const s = (asks, qty) => sellPlan({ asks, bids: [[1, 999]] }, qty).chaos;
  assert.equal(s([[11.5, 2], [11.7, 10], [11.75, 148]], 10), 116);
  assert.equal(s([[14.33, 3], [14.5, 2], [15, 62]], 7), 104);
  assert.equal(s([[14, 3], [15, 96]], 7), 104);
  assert.equal(s([[11, 1], [11.43, 7], [11.5, 8]], 5), 57);
  assert.equal(s([[11.5, 172]], 5), 57);
  assert.equal(s([[15, 301]], 3), 44);
});
test('never asks less than the waiting buyers pay, and copes with no sellers', () => {
  assert.equal(sellPlan({ asks: [[5, 100]], bids: [[6, 50]] }, 4).chaos, 24);
  assert.equal(sellPlan({ asks: [], bids: [[10, 50]] }, 4).chaos, 44);
  assert.equal(sellPlan({ asks: [], bids: [] }, 4).chaos, 0);
});
test('plan buys the cheap sellers right away and respects money, gold and cap', () => {
  const o = { ...king, chaos: 160, have: 61, gold: 363229, rate: 13, fee: 1500, cap: 7, share: 0.667 }, p = planFlip(o);
  assert.deepEqual([p.verdict, p.way, p.qty, p.limit, p.order, p.sell.chaos], ['go', 'instant', 7, 153, 1071, 104]);
  assert.ok(planFlip({ ...o, gold: 60000 }).qty < 7);
  assert.equal(planFlip({ ...o, gold: 100 }).verdict, 'short');
  assert.equal(planFlip({ ...o, sell: { asks: [[11, 50]], bids: [[10, 50]] } }).verdict, 'skip');
  assert.equal(planFlip({ ...o, buy: { asks: [], bids: [] } }).verdict, 'empty');
  assert.equal(planFlip({ ...o, buy: { ...king.buy, asks: [[200, 5]] } }).way, 'bid');
});
test('swap asks a bit worse than the list, so it fills at once', () => {
  const s = swapOrder(king.swap, 13, 1010);
  assert.ok(s.chaos >= 79 && s.chaos <= 82, `${s.chaos}`); assert.equal(s.expect, 79); assert.ok(s.want >= 1010 && s.want < 1023);
  assert.equal(swapOrder(null, 13, 500).chaos, 40);
  assert.equal(exaltedRoom(44, 0, 0), 57 * 20);
});
test('a round goes swap, buy, swap the rest, buy, sell, done', () => {
  const m = { chaos: 160, have: 61, gold: 363229, rate: 13.6 }, r = S.newRound(KING, 'instant', 7, at);
  let s = S.nextStep(r, m, king, 1500); assert.equal(s.kind, 'swap'); assert.ok(m.have + s.want >= 1071);
  S.didSwap(m, 735, 56); // only part filled, like the real one
  s = S.nextStep(r, m, king, 1500); assert.deepEqual([s.kind, s.qty, s.order], ['buy', 5, 765]);
  S.didBuy(r, m, 5, 740, 'exalted', 1500); assert.equal(m.have, 56);
  s = S.nextStep(r, m, king, 1500); assert.equal(s.kind, 'swap'); S.didSwap(m, s.want, s.expect);
  s = S.nextStep(r, m, king, 1500); assert.deepEqual([s.kind, s.qty], ['buy', 2]); S.didBuy(r, m, 2, 306, 'exalted', 1500);
  s = S.nextStep(r, m, king, 1500); assert.deepEqual([s.kind, s.chaos], ['sell', 104]);
  const before = m.gold; S.placeSale(r, m, 7, 104, at); assert.equal(m.gold, before - 16640);
  S.didSell(r, m, 3, 45); s = S.nextStep(r, m, king, 1500); assert.deepEqual([s.kind, s.qty, s.chaos], ['wait', 4, 59]);
  S.didSell(r, m, 4, 59); assert.equal(S.nextStep(r, m, king, 1500).kind, 'done');
  const t = S.toTrade(r); assert.equal(t.sold, 104); assert.equal(t.qty, 7); assert.ok(t.cost > 76 && t.cost < 83, `${t.cost}`);
});
test('the round stops when the cheap ones are gone, and asks for fresh lists', () => {
  const m = { chaos: 190, have: 500, gold: 1e6, rate: 13 }, r = S.newRound(KING, 'instant', 5, at);
  const s = S.nextStep(r, m, { ...king, buy: { ...king.buy, asks: [[145, 3], [190, 9]] } }, 1500);
  assert.deepEqual([s.kind, s.qty, s.short], ['buy', 3, 2]);
  assert.deepEqual(S.nextStep(r, m, { ...king, buy: { ...king.buy, asks: [[190, 9]] } }, 1500).why, 'price');
  assert.deepEqual(S.nextStep(r, m, king, 1500, Date.now() + 7 * 60000), { kind: 'show', screen: 'buy' });
  assert.equal(S.nextStep(r, { ...m, have: 0, gold: 9000 }, king, 1500).why, 'gold');
});
test('a full bag is bought in parts', () => {
  const m = { chaos: 800, have: 0, gold: 1e7, rate: 13 }, r = S.newRound(KING, 'instant', 12, at);
  const s = S.nextStep(r, m, king, 1500, Date.now(), 10);
  assert.equal(s.kind, 'swap'); assert.ok(s.want <= 1013 && s.want < 12 * 153);
  assert.equal(S.nextStep(r, m, king, 1500, Date.now(), 59).why, 'bag');
});
test('a bid that is cancelled loses its gold, a closed one gives the rest back', () => {
  const m = { chaos: 10, have: 1000, gold: 50000, rate: 13 }, r = S.newRound(KING, 'bid', 5, at), step = S.nextStep(r, m, king, 1500);
  assert.deepEqual([step.kind, step.waits, step.ratio], ['buy', true, 139]);
  S.placeBid(r, m, step, 1500, at); assert.deepEqual([m.have, m.gold], [305, 42500]);
  S.endBid(r, m, 0, 0, 1500, true); assert.deepEqual([m.have, m.gold, r.gold], [1000, 42500, 7500]);
  S.placeBid(r, m, step, 1500, at); S.endBid(r, m, 2, 278, 1500, false);
  assert.deepEqual([m.have, m.gold, r.bought], [722, 39500, 2]);
});
test('the bag explains what an order did', () => {
  const before = { chaos: 189, have: 40, gold: 213929 }, swap = { kind: 'swap', want: 1010, chaos: 78 };
  assert.deepEqual(S.guess(swap, before, { chaos: 133, exalted: 775, gold: 125729, unclear: 0 }, 1000), { got: 735, paid: 56 });
  assert.equal(S.guess(swap, before, { chaos: 133, exalted: 775, gold: 125000, unclear: 0 }, 1000), null);
  assert.deepEqual(S.guess({ kind: 'buy', pay: 'exalted', qty: 7, order: 1071 }, { chaos: 85, have: 1079, gold: 241069 }, { chaos: 85, exalted: 40, gold: 230569, unclear: 0 }, 1500), { got: 7, paid: 1039 });
  assert.deepEqual(S.guess({ kind: 'wait', what: 'sell', qty: 7, chaos: 104 }, { chaos: 85, have: 40, gold: 213929 }, { chaos: 189, exalted: 40, gold: 213929, unclear: 0 }, 1500), { got: 7, paid: 104 });
});
test('gold fees', () => {
  for (const [n, f] of [['Preserved Cranium', 540], ['Omen of Sinistral Necromancy', 1000], ['Perfect Orb of Augmentation', 180], ["Tzamoto's Soul Core of Ferocity", 1000], ["Fenumus' Rune of Agony", 1000], ['Soul Core of Jiquani', 850], ['Perfect Iron Rune', 1500], [KING, 1500], ['Something New', null]]) assert.equal(feeFor(n), f, n);
});
test('ratings rank by profit percent, proven items first', () => {
  const [a, b, c, d] = rank(seed.trades);
  assert.deepEqual([a.item, a.method, a.trades, Math.round(a.returnPct * 100), a.proven], ['Preserved Cranium', 'exalted', 6, 35, true]);
  assert.deepEqual([b.item, b.trades, Math.round(b.returnPct * 100), b.proven], [KING, 1, 36, false]);
  assert.deepEqual([c.item, c.trades, Math.round(c.returnPct * 100)], ['Omen of Sinistral Necromancy', 2, 24]);
  assert.deepEqual([d.method, d.trades, d.profit], ['chaos', 2, 9]);
  assert.equal(learnedCap(seed.trades, 'Preserved Cranium'), 10); assert.equal(learnedCap(seed.trades, KING), null);
  assert.equal(ownResult(seed.trades, 'Nothing'), null);
});
test('cancelled orders cost gold but not profit', () => {
  const [g] = focus([{ item: 'A', method: 'chaos', status: 'cancelled', gold: 5000, cost: 10, sold: 12 }]);
  assert.deepEqual([g.trades, g.cancelled, g.profit, g.gold], [0, 1, 0, 5000]);
});
const pair = (id, rate, volume) => ({ id, history: ['2026-12-22', '2026-12-23', '2026-12-24'].map((d) => ({ timestamp: `${d}T00:00:00Z`, rate, volumePrimaryValue: volume })) });
const divine = { ex: new Map(), ch: new Map() };
for (const d of ['2026-12-22', '2026-12-23', '2026-12-24']) { divine.ex.set(d, { rate: 300 }); divine.ch.set(d, { rate: 25 }); }
test('finder compares the two prices and drops thin items', () => {
  const r = toRow({ name: 'X' }, [pair('exalted', 48, 100), pair('chaos', 5, 100)], divine, 'Abyss');
  assert.equal(Math.round(r.gap * 100), 25); assert.equal(r.boughtPerHour, 625); assert.equal(r.soldPerHour, 500);
  assert.equal(toRow({ name: 'X' }, [pair('exalted', 48, 5), pair('chaos', 5, 100)], divine, 'Abyss'), null);
  assert.equal(toRow({ name: 'X' }, [pair('chaos', 5, 100)], divine, 'Abyss'), null);
  assert.equal(estimate(r, { chaos: 100, gold: 1e6, rate: 12 }, 540).qty, 25);
});
test('store keeps data safe', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flip-'));
  const file = new URL('../seed/flips.json', import.meta.url);
  const s = new Store(dir, file);
  assert.equal(s.save({ ...s.state, trades: [] }).ok, true);
  assert.equal(s.save({ ...seed, rev: 0 }).ok, false, 'an old tab must not overwrite newer data');
  assert.throws(() => s.save({ rev: 1 }));
  assert.equal(fs.readdirSync(path.join(dir, 'backups')).length, 1);
  fs.writeFileSync(path.join(dir, 'flips.json'), '{broken');
  assert.throws(() => new Store(dir, file), /can't be read/);
  assert.equal(fs.readFileSync(path.join(dir, 'flips.json'), 'utf8'), '{broken');
});

test('gold: limits follow the Omen price', async () => {
  const G = await import('../public/gold.js');
  const cost = G.costInGold(6 / 11, 120, 6900), first = { ...G.MEASURED, omens: G.MEASURED.omens.slice(0, 20) }, a = G.limits(first, cost, 550), b = G.limits(first, cost * 2, 550);
  assert.equal(G.MEASURED.omens.length, 40);
  assert.ok(Math.abs(a.even - 1387) < 3 && a.good > 1900 && a.good < 2300 && a.safe > 3000 && a.safe < 3700, JSON.stringify([a.even, a.good, a.safe]));
  assert.ok(Math.abs(b.good / a.good - 2) < 1e-9);
  assert.ok(Math.abs(a.sums.reduce((s, [, p]) => s + p, 0) - 1) < 1e-9);
  assert.ok(G.chance(a.sums, 2500, cost) > 0.85 && G.chance(a.sums, 1000, cost) < 0.2);
  assert.deepEqual([{ price: 3000 }, { price: 1500 }, { blue: true, price: 1000 }, { blue: true, price: 1000, after: 2500 }, { blue: true, price: 1000, after: 1500 }, { blue: true, price: 300 }].map((i) => G.advise(i, a)), ['omen', 'sell', 'regal-omen', 'omen', 'sell', 'sell']);
});
test('gold: the second real test adds up', async () => {
  const G = await import('../public/gold.js');
  const rows = [[3468, 0, 31212], [3052, 0, 508], [2529, 0, 2529], [2327, 0, 13962], [2258, 0, 1129], [889, 2192, 10960], [863, 2348, 25828], [817, 1923, 3846], [813, 1780, 7120], [707, 1608, 1608]];
  const r = G.batchResult(rows.map(([price, after, sold]) => ({ blue: !!after, price, after, sold })), 6 / 11, 1 / 16, 6900);
  assert.equal(r.end, 102375); assert.equal(r.plain, 17723); assert.equal(r.extra, 82852); assert.ok(r.profit > 5.9 && r.profit < 6.4);
});
test('gold: typed price counts for 2 hours, value of chaos comes from trades', async () => {
  const G = await import('../public/gold.js'), at = Date.parse('2026-12-25T12:00:00Z');
  assert.equal(G.priceNow({ perChaos: 2, at: '2026-12-25T11:00:00Z' }, 0.6, at).chaos, 0.5);
  assert.equal(G.priceNow({ perChaos: 2, at: '2026-12-25T09:00:00Z' }, 0.6, at).chaos, 0.6);
  assert.equal(G.priceNow(null, undefined, at), null);
  const t = { status: 'done', cost: 10, sold: 15, gold: 30000 };
  assert.equal(G.goldPerChaos([t, t, t]).value, 6000); assert.equal(G.goldPerChaos([t]).value, 6900); assert.equal(G.goldPerChaos([{ ...t, sold: 5 }, t, { ...t, sold: 5 }]).value, 6900);
});

// One hour as the game sends it: 12 Exalted per Chaos, 25 Chaos per Divine. [item id, amount, currency, paid]
const I = 'Metadata/Items/', [CH, DV, EX, CORE, IRON] = ['Currency/CurrencyRerollRare', 'Currency/CurrencyModValues', 'Currency/CurrencyAddModToRare', 'Currency/CurrencyIncursionModifySoulCore', 'SoulCores/RuneEnhancePerfect'];
const market = (a, qa, b, qb, league = 'L') => ({ league, market_pair: [I + a, I + b], volume_traded: { [I + a]: qa, [I + b]: qb } });
const hour = (core) => ({ markets: [market(CH, 100, EX, 1200), market(CH, 2500, DV, 100), market(CORE, 100, EX, core), market(CH, 34000, CORE, 2000), market(IRON, 600, CH, 18000), market(DV, 720, IRON, 500), market(CORE, 5, EX, 5, 'HC L')] });
const names = JSON.parse(fs.readFileSync(new URL('../seed/ids.json', import.meta.url))), iron = names[IRON];
test('hourly trades: both directions of a pair, own league only', () => {
  const d = digest(hour(16800), 'L');
  assert.deepEqual([d.exPerChaos, d.chaosPerDivine, d.items['Core Destabiliser'].exalted, d.items['Core Destabiliser'].chaos], [12, 25, [100, 168], [2000, 17]]);
  assert.equal(digest({ markets: [] }, 'L'), null);
  assert.equal(new Set(Object.values(names)).size, Object.keys(names).length, 'every name once');
});
test('a crash hour cannot fake a gap', () => {
  const usual = Array.from({ length: 7 }, () => digest(hour(16800), 'L')), rows = hourlyRows([digest(hour(4000), 'L'), ...usual]), core = rows.find((r) => r.name === 'Core Destabiliser');
  assert.ok(Math.abs(core.exalted.buy - 168) < 1e-9); assert.equal(Math.round(core.exalted.gap * 1000), 214); assert.equal(core.exalted.perHour, 100);
  assert.equal(core.divine, null);
  const r = rows.find((x) => x.name === iron).divine; assert.equal(Math.round(r.gap * 100), 20); assert.deepEqual([r.open, r.hours], [8, 8]);
});
test('an item that stopped trading is left out, and poe.ninja rows stay', () => {
  const quiet = digest({ markets: hour(1).markets.slice(0, 2) }, 'L');
  assert.equal(hourlyRows([quiet, quiet, digest(hour(16800), 'L')]).length, 0);
  const rows = mergeHourly([{ name: 'Only ninja', ex: 1, chaos: 2 }], { rows: hourlyRows([digest(hour(16800), 'L')]) });
  assert.deepEqual(rows.map((r) => r.name).sort(), ['Core Destabiliser', 'Only ninja', iron].sort());
  assert.equal(mergeHourly([{ name: 'Only ninja' }], undefined).length, 1);
});
test('plan stays inside the money, and sells for whole Divines', () => {
  const rates = { exPerChaos: 12, chaosPerDivine: 25 }, list = P.ways(hourlyRows([digest(hour(16800), 'L')]), feeFor).filter(P.goodEnough);
  assert.equal(list.length, 2);
  for (const [chaos, gold] of [[341, 17151], [341, 650000], [60, 40000], [2000, 5e6], [20, 100]]) for (const most of [1, 4]) {
    const p = P.planRound(list, { chaos, gold }, rates, most, 0.667);
    assert.ok(p.cost <= chaos + 1e-6 && p.gold <= gold && p.lines.length <= most, JSON.stringify([chaos, gold, p.cost, p.gold]));
    for (const l of p.lines) { assert.ok(l.cost <= chaos * 0.667 + 1e-6 && l.qty <= l.cap && l.profit > 0); assert.equal(l.get, Math.floor(l.get)); }
  }
  assert.equal(P.planRound(list, { chaos: 20, gold: 100 }, rates).lines.length, 0);
  assert.ok(P.planRound(list, { chaos: 341, gold: 650000 }, rates).lines.length === 2);
});
test('a Divine sale may take a bit more of the market when 1 Divine needs it', () => {
  const cap = (perHour, sell) => P.ways([{ name: 'A', divine: { sell, perHour } }], () => 1)[0].cap;
  assert.deepEqual([cap(25, 0.46), cap(8, 0.3), cap(600, 1.4)], [3, 1, 60]);
});
test('plan limits leave exactly 15%, and the swap uses the Exalted you hold', () => {
  const rates = { exPerChaos: 12, chaosPerDivine: 25 }, c = { way: 'exalted', name: 'A', buy: 168, sell: 17, fee: 250, cap: 10 }, l = P.line(c, 8, rates), lim = P.limitsFor(l, rates);
  assert.ok(Math.abs(17 / (lim.pay / 12) - 1.15) < 1e-9 && Math.abs(lim.get / 14 - 1.15) < 1e-9);
  assert.equal(l.gold, 1344 * 120 + 8 * 250 + 136 * 160);
  assert.deepEqual(P.firstSwap([l], 144, rates), { need: 1344, want: 1200, chaos: 100 });
  assert.equal(P.firstSwap([l], 5000, rates).want, 0);
});
