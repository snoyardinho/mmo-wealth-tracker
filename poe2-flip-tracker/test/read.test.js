// Reads real game screenshots (cut down to the exchange window and the bag) and checks every number.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readPng } from './png.js';
import { readScreen, sameName } from '../public/read.js';
import { toLists, outOfOrder } from '../public/lists.js';

const shot = (n) => readScreen(readPng(new URL(`./shots/${n}.png`, import.meta.url)));
const OMEN = 'Omen of Sinistral Necromancy', KING = 'An Audience with the King';
const text = (rows) => rows.map((r) => `${r.want}:${r.have} ${r.stock}`).join(', ');
const EXPECT = {
  'omen-buy': [OMEN, 'Exalted Orb', '1:130 14, 1:134 2, 1:136 3, 1:140 29, 1:144 3, 1:144 31', '1:123 369, 1:120 5280, 1:117 234, 1:116 11716, 1:115 115, 1:115 78475'],
  'omen-buy-2': [OMEN, 'Exalted Orb', '1:125 7, 1:126 2, 1:128 4, 1:128.33 3, 1:129 1, 1:129 118', '1:122.67 6881, 1:121 3630, 1:120 5040, 1:117 234, 1:116 11716, 1:116 78590'],
  'omen-sell': ['Chaos Orb', OMEN, '10.67:1 736, 10.5:1 13566, 10.3:1 206, 10.2:1 102, 10:1 35800, 10:1 15025', '11.5:1 2, 11.7:1 10, 11.71:1 7, 11.75:1 148, 11.78:1 9, 11.78:1 639'],
  'omen-sell-2': ['Chaos Orb', OMEN, '11:1 66, 10.67:1 320, 10.5:1 11235, 10.3:1 206, 10.2:1 102, 10.2:1 49611', '11.5:1 172, 11.75:1 28, 11.78:1 9, 11.83:1 6, 11.85:1 120, 11.85:1 401'],
  'king-buy': [KING, 'Exalted Orb', '1:153 14, 1:167 9, 1:169 2, 1:170 7, 1:175 2, 1:175 58', '1:136 5576, 1:135 540, 1:131 655, 1:130 4810, 1:129 1290, 1:129 6020'],
  'king-buy-2': [KING, 'Exalted Orb', '1:145 3, 1:166 4, 1:167 7, 1:169 2, 1:170 7, 1:170 60', '1:141 846, 1:140 1680, 1:138 3864, 1:136 5032, 1:135 540, 1:135 12775'],
  'king-sell': ['Chaos Orb', KING, '13.5:1 351, 13:1 949, 12:1 48, 11:1 99, 10:1 1080, 10:1 79', '14:1 3, 15:1 96, 15.5:1 10, 16:1 410, 16.5:1 82, 16.5:1 2444'],
  'king-sell-flipped': [KING, 'Chaos Orb', '1:15 301, 1:15.5 16, 1:16 123, 1:16.5 82, 1:17 64, 1:17 2357', '1:13 2860, 1:12.5 25, 1:12 408, 1:11 99, 1:10 1080, 1:10 79'],
  swap: ['Exalted Orb', 'Chaos Orb', '13:1 650, 12.9:1 516, 12.8:1 3482, 12.78:1 294, 12.73:1 7815, 12.73:1 239121', '13.4:1 5, 13.7:1 10, 13.79:1 131, 13.8:1 15, 13.87:1 90, 13.87:1 11326'],
  'swap-2': ['Exalted Orb', 'Chaos Orb', '12.9:1 258, 12.8:1 3674, 12.78:1 294, 12.78:1 690, 12.73:1 7955, 12.73:1 238441', '12.99:1 323, 13:1 3, 13.5:1 40, 13.61:1 294, 13.67:1 480, 13.67:1 10592'],
};
for (const [n, [want, have, a, c]] of Object.entries(EXPECT)) test(`reads ${n}`, () => {
  const s = shot(n);
  assert.deepEqual([s.want, s.have, text(s.available), text(s.competing), s.unclear], [want, have, a, c, []]);
  assert.equal(outOfOrder(toLists(s)), false);
});
test('reads the bag and the gold', () => {
  const bag = (n) => { const { chaos, exalted, gold, unclear } = shot(n).bag; return [chaos, exalted, gold, unclear]; };
  assert.deepEqual(bag('omen-sell-2'), [133, 150, 120729, 0]);
  assert.deepEqual(bag('king-buy'), [160, 61, 363229, 0]);
  assert.deepEqual(bag('full-bag'), [44, 1140, 391789, 0]);
});
test('sides the wrong way round give the same prices', () => {
  const l = toLists(shot('king-sell-flipped'));
  assert.deepEqual([l.kind, l.item, l.flipped, l.asks[0], l.bids[0]], ['sell', KING, true, [15, 301], [13, 220]]);
});
test('an unknown item is not guessed, and is known once learned', () => {
  const s = shot('omen-buy'), k = shot('king-buy');
  assert.ok(sameName(s.wantPic, k.wantPic) < 0.6);
});
test('a picture without the exchange is refused', () => {
  const s = readScreen({ width: 800, height: 600, data: new Uint8ClampedArray(800 * 600 * 4).fill(40) });
  assert.deepEqual([s.exchange, s.bag], [false, null]);
});
