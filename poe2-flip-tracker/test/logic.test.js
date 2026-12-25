import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { calculate, estimate, askBelow, planChaos } from '../public/calc.js';
import { feeFor } from '../public/fees.js';
import { rank, focus } from '../public/stats.js';
import { toRow } from '../market.js';
import { Store } from '../store.js';

const seed = JSON.parse(fs.readFileSync(new URL('../seed/flips.json', import.meta.url)));
const omen = { ex: 87, ask: 9.9, now: 9.1, rate: 12, have: 27, chaos: 111, gold: 75017, cap: 10, fee: 1000 };

test('Omen round gives the real orders and stops at the gold limit', () => {
  const r = calculate(omen);
  assert.equal(r.verdict, 'go');
  assert.deepEqual([r.ex.qty, r.ex.swapEx, r.ex.swapChaos, r.ex.sell, r.ex.quick], [5, 420, 35, 49, 45]);
  assert.ok(r.ex.gold <= 75017);
});
test('sell price stays under the first seller', () => {
  assert.equal(askBelow(5, 10), 49); assert.equal(askBelow(5, 8), 39); assert.equal(askBelow(9.9, 5), 49);
});
test('thin gap is not a go, and no money is reported', () => {
  assert.equal(calculate({ ex: 51, ask: 4.75, now: 4.74, rate: 12, have: 0, chaos: 999, gold: 1e7, cap: 10, fee: 180 }).verdict, 'small');
  const r = calculate({ ...omen, gold: 100 });
  assert.equal(r.verdict, 'short'); assert.equal(r.chaos, null);
});
test('chaos-only round 7 gives +1 per batch', () => {
  const p = planChaos({ now: 4.7, ask: 5, fee: 540 }, 8);
  assert.deepEqual([p.cost, p.sell, p.profit, p.gold], [38, 39, 1, 10560]);
});
test('gold fees', () => {
  for (const [n, f] of [['Preserved Cranium', 540], ['Omen of Sinistral Necromancy', 1000], ['Perfect Orb of Augmentation', 180], ["Tzamoto's Soul Core of Ferocity", 1000], ["Fenumus' Rune of Agony", 1000], ['Soul Core of Jiquani', 850], ['Perfect Iron Rune', 1500], ['Something New', null]]) assert.equal(feeFor(n), f, n);
});
test('seeded rounds add up and rank by profit percent, proven items first', () => {
  assert.equal(focus(seed.trades).reduce((s, g) => s + g.profit, 0), 108.5);
  const [a, b, c] = rank(seed.trades);
  assert.deepEqual([a.method, a.trades, a.profit, a.perTrade], ['exalted', 6, 75, 12.5]);
  assert.equal(Math.round(a.returnPct * 100), 35);
  assert.deepEqual([b.item, b.trades, b.profit, b.proven], ['Omen of Sinistral Necromancy', 1, 24.5, false]);
  assert.deepEqual([c.method, c.trades, c.profit, c.proven], ['chaos', 2, 9, false]);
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
  assert.equal(Math.round(r.gap * 100), 25); assert.equal(r.boughtPerDay, 625); assert.equal(r.soldPerDay, 500);
  assert.equal(toRow({ name: 'X' }, [pair('exalted', 48, 5), pair('chaos', 5, 100)], divine, 'Abyss'), null);
  assert.equal(toRow({ name: 'X' }, [pair('chaos', 5, 100)], divine, 'Abyss'), null);
  assert.equal(estimate(r, { chaos: 100, gold: 1e6, rate: 12 }, 540).qty, 2);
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
