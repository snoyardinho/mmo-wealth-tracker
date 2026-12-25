// Reads the exchange price lists, the bag and the gold from a game screenshot.
// The game draws its text with fixed pixels, so plain picture matching is enough. Nothing leaves the PC.
import { GLYPHS, ICONS, NAMES } from './glyphs.js';

const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const load = (t) => ({ ...t, px: bytes(t.px) });
const SETS = Object.fromEntries(['list', 'bag', 'gold'].map((k) => [k, GLYPHS[k].map(load)]));
const ANCHORS = Object.fromEntries(['title', 'available', 'competing', 'inventory'].map((k) => [k, prepare(load(GLYPHS[k]))]));

/** Picks strong light and dark points spread over the picture, so searching is quick. */
function prepare(t) {
  const sorted = [...t.px].sort((a, b) => a - b), lo = sorted[Math.floor(sorted.length * 0.12)], hi = sorted[Math.floor(sorted.length * 0.88)];
  const dark = [], light = [];
  t.px.forEach((v, i) => { if (v <= lo) dark.push(i); else if (v >= hi) light.push(i); });
  const some = (a) => Array.from({ length: 60 }, (_, k) => a[Math.floor(((k + 0.5) * a.length) / 60)]);
  return { ...t, dark: some(dark), light: some(light) };
}

export function toGray({ data, width, height }) {
  const g = new Uint8ClampedArray(width * height);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = data[j] * 0.299 + data[j + 1] * 0.587 + data[j + 2] * 0.114;
  return { g, width, height };
}

/** How alike two patches are, from -1 to 1, whatever their brightness. */
function likeness(im, x, y, t) {
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, n = t.px.length;
  for (let j = 0, k = 0; j < t.h; j++) for (let i = 0, p = (y + j) * im.width + x; i < t.w; i++, k++, p++) { const a = im.g[p], b = t.px[k]; sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b; }
  const v = (saa - (sa * sa) / n) * (sbb - (sb * sb) / n);
  return v > 0 ? (sab - (sa * sb) / n) / Math.sqrt(v) : 0;
}

function find(im, t, box = [0, 0, im.width, im.height]) {
  const [x0, y0] = [Math.max(0, box[0]), Math.max(0, box[1])], x1 = Math.min(im.width, box[2]) - t.w, y1 = Math.min(im.height, box[3]) - t.h;
  const at = (list) => Int32Array.from(list, (i) => Math.floor(i / t.w) * im.width + (i % t.w)), dark = at(t.dark), light = at(t.light);
  let best = null;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const p = y * im.width + x; let good = 0;
    for (let k = 0; k < 60; k++) { if (im.g[p + light[k]] > im.g[p + dark[k]] + 25) good++; if (k === 11 && good < 8) break; }
    if (good < 44) continue;
    const s = likeness(im, x, y, t);
    if (s > 0.6 && (!best || s > best.s)) best = { x, y, s };
  }
  return best;
}

/** Share of a letter's own pixels that agree with the picture. 255 in a letter means "depends on the background". */
function fit(im, x, y, t) {
  if (x < 0 || y < 0 || x + t.w > im.width || y + t.h > im.height) return 0;
  let off = 0, n = 0;
  for (let j = 0, k = 0; j < t.h; j++) for (let i = 0, p = (y + j) * im.width + x; i < t.w; i++, k++, p++) { const b = t.px[k]; if (b === 255) continue; n++; off += Math.min(120, Math.abs(im.g[p] - b)); }
  return n ? 1 - off / n / 120 : 0;
}

/** Light blobs inside a box. */
function blobs(im, [x0, y0, x1, y1], min) {
  const w = x1 - x0, h = y1 - y0, seen = new Uint8Array(w * h), out = [], lit = (x, y) => im.g[(y + y0) * im.width + x + x0] > min;
  for (let s = 0; s < seen.length; s++) {
    if (seen[s] || !lit(s % w, Math.floor(s / w))) continue;
    const stack = [s]; seen[s] = 1; let n = 0, a = w, b = h, c = 0, d = 0;
    while (stack.length) {
      const q = stack.pop(), x = q % w, y = Math.floor(q / w); n++; a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y);
      for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) { const X = x + i, Y = y + j, Q = Y * w + X; if (X >= 0 && Y >= 0 && X < w && Y < h && !seen[Q] && lit(X, Y)) { seen[Q] = 1; stack.push(Q); } }
    }
    out.push({ x: a + x0, y: b + y0, w: c - a + 1, h: d - b + 1, n });
  }
  return out;
}

/** Best letter whose own ink starts about at x, with its top about at y. */
function letter(im, x, y, set, slack) {
  let best = { s: 0 };
  for (const t of set) for (let j = -slack; j <= slack; j++) for (let i = -1; i <= 1; i++) { const s = fit(im, x - 1 + i, y - 1 + j, t); if (s > best.s) best = { s, ch: t.ch, end: x + i + t.w - 2 }; }
  return best;
}

/** Reads one line of the list from its blobs. Returns null when a letter is not clear. */
function readLine(im, parts) {
  let text = '', worst = 1;
  const dots = parts.filter((b) => b.h <= 3 && b.w <= 4), rest = parts.filter((b) => !dots.includes(b)), marks = [];
  for (const b of rest) {
    let x = b.x; const end = b.x + b.w;
    while (x < end - 1) {
      const wide = end - x > 11, r = letter(im, x, b.y, SETS.list, wide || x > b.x ? 3 : 1);
      if (r.s < 0.72) return null;
      marks.push({ x, ch: r.ch }); worst = Math.min(worst, r.s); x = Math.max(r.end, x + 2);
      if (!wide) break;
    }
  }
  for (const d of dots) { const twin = dots.find((o) => o !== d && Math.abs(o.x - d.x) <= 1 && Math.abs(o.y - d.y) >= 4); if (!twin) marks.push({ x: d.x, ch: '.' }); else if (d.y < twin.y) marks.push({ x: d.x, ch: ':' }); }
  marks.sort((a, b) => a.x - b.x);
  text = marks.map((m) => m.ch).join('');
  return { text, worst };
}

const number = (s) => (/^\d{1,3}(,\d{3})*(\.\d+)?$|^\d+(\.\d+)?$/.test(s) ? Number(s.replaceAll(',', '')) : NaN);

/** Rows under a heading, as { want, have, stock, more }. */
function readRows(im, head, bottom) {
  const x0 = head.x - 15, x1 = head.x + 187, split = head.x + 84;
  const all = blobs(im, [x0, head.y + 40, x1, Math.min(bottom, im.height)], 118).filter((b) => b.h <= 16 && b.w <= 30 && b.n >= 2);
  const lines = [];
  for (const b of all.filter((o) => o.h >= 8).sort((a, c) => a.y - c.y)) { const mid = b.y + 6, l = lines.find((o) => Math.abs(o.mid - mid) < 9); if (l) l.parts.push(b); else lines.push({ mid, parts: [b] }); }
  for (const b of all.filter((o) => o.h < 8)) { const l = lines.find((o) => Math.abs(o.mid - (b.y + b.h / 2)) <= 9); if (l) l.parts.push(b); }
  const rows = [], bad = [];
  lines.forEach((l, i) => {
    const left = readLine(im, l.parts.filter((b) => b.x < split)), right = readLine(im, l.parts.filter((b) => b.x >= split));
    const m = left && /^([<>]?)([\d.,]+):([\d.,]+)$/.exec(left.text), want = m ? number(m[2]) : NaN, have = m ? number(m[3]) : NaN, stock = right ? number(right.text) : NaN;
    if (want > 0 && have > 0 && stock > 0) rows.push({ want, have, stock, more: !!m[1] }); else bad.push(i + 1);
  });
  return { rows, bad };
}

/* Item names are remembered as small black and white pictures. */
const NW = 158, NH = 40;
function namePicture(im, x, y) {
  if (x < 0 || y < 0 || x + NW > im.width || y + NH > im.height) return null;
  const bits = new Uint8Array((NW * NH) / 8); let ink = 0;
  for (let j = 0, k = 0; j < NH; j++) for (let i = 0; i < NW; i++, k++) if (im.g[(y + j) * im.width + x + i] > 105) { bits[k >> 3] |= 1 << (k & 7); ink++; }
  return ink < 40 ? null : btoa(String.fromCharCode(...bits));
}
const on = (b, k) => (b[k >> 3] >> (k & 7)) & 1;
/** Overlap of two name pictures from 0 to 1, allowing one pixel of movement. */
export function sameName(a, b) {
  const A = bytes(a), B = bytes(b); let best = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    let both = 0, any = 0;
    for (let y = 1; y < NH - 1; y++) for (let x = 1; x < NW - 1; x++) { const p = on(A, y * NW + x), q = on(B, (y + dy) * NW + x + dx); both += p & q; any += p | q; }
    best = Math.max(best, any ? both / any : 0);
  }
  return best;
}
// Names like "Level 18" and "Level 19" differ in one number, so an item must match almost exactly.
function nameOf(pic, learned) {
  if (!pic) return null;
  let best = null;
  for (const [name, pics] of [...Object.entries(NAMES), ...Object.entries(learned ?? {})]) for (const p of [pics].flat()) { const s = sameName(pic, p); if (s > (name === 'Exalted Orb' || name === 'Chaos Orb' ? 0.8 : 0.975) && (!best || s > best.s)) best = { name, s }; }
  return best?.name ?? null;
}

/* Bag and gold */
const SLOT = 52.7;
function icon(im, x, y) {
  let best = null;
  for (const [name, b64] of Object.entries(ICONS)) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const t = { w: 30, h: 28, px: bytes(b64) }, s = likeness(im, x + 11 + i, y + 20 + j, t); if (s > 0.75 && (!best || s > best.s)) best = { name, s }; }
  return best?.name;
}
function stack(im, x, y) {
  let text = '', from = x + 4, to = x + 9;
  for (let n = 0; n < 4; n++) {
    let best = { s: 0 };
    // Left to right, so the 1 of 17 is not skipped for a clearer 7.
    for (let i = from; i <= to && !(best.s > 0.88 && i > best.x + 1); i++) for (const t of SETS.bag) for (let j = 0; j <= 7; j++) { const s = fit(im, i, y + j, t); if (s > best.s) best = { s, x: i, ch: t.ch, end: i + t.w - 1 }; }
    if (best.s < 0.8) break;
    text += best.ch; from = best.end - 2; to = best.end + 1;
  }
  return text ? Number(text) : NaN;
}
function readBag(im) {
  const head = find(im, ANCHORS.inventory, [Math.floor(im.width * 0.4), 0, im.width, 200]) ?? find(im, ANCHORS.inventory);
  if (!head) return null;
  const x0 = head.x - 252, y0 = head.y + 530;
  if (x0 < 0 || x0 + 12 * SLOT > im.width || y0 + 5 * SLOT > im.height) return null;
  const out = { chaos: 0, exalted: 0, used: 0, unclear: 0, gold: null };
  for (let r = 0; r < 5; r++) for (let c = 0; c < 12; c++) {
    const x = Math.floor(x0 + SLOT * c), y = Math.floor(y0 + SLOT * r); let sum = 0;
    for (let j = 12; j < 44; j += 2) for (let i = 10; i < 44; i += 2) sum += im.g[(y + j) * im.width + x + i];
    if (sum / 272 < 26) continue;
    out.used++;
    const name = icon(im, x, y); if (!name) continue;
    const n = stack(im, x, y); if (n >= 1 && n <= 20) out[name] += n; else out.unclear++;
  }
  const gy = head.y + 812, gold = blobs(im, [head.x - 220, gy - 4, head.x - 150, Math.min(im.height, gy + 22)], 110).filter((b) => b.h >= 8 && b.h <= 15).sort((a, b) => a.x - b.x).map((b) => letter(im, b.x, b.y, SETS.gold, 1));
  if (gold.length && gold.every((g) => g.s > 0.75)) out.gold = Number(gold.map((g) => g.ch).join(''));
  return out;
}

/** picture: { data, width, height } at the size the game draws on a 1080-line screen. */
export function readScreen(picture, learned) {
  const im = toGray(picture), title = find(im, ANCHORS.title, [0, 0, im.width, Math.ceil(im.height * 0.5)]) ?? find(im, ANCHORS.title);
  const out = { exchange: !!title, want: null, have: null, wantPic: null, havePic: null, available: [], competing: [], unclear: [], bag: readBag(im) };
  if (!title) return out;
  out.wantPic = namePicture(im, title.x - 205, title.y + 102); out.havePic = namePicture(im, title.x + 295, title.y + 102);
  out.want = nameOf(out.wantPic, learned); out.have = nameOf(out.havePic, learned);
  const area = [title.x - 20, title.y + 30, title.x + 250, title.y + 560];
  const a = find(im, ANCHORS.available, area), c = find(im, ANCHORS.competing, area);
  out.lists = !!(a || c);
  if (a) { const r = readRows(im, a, c ? c.y - 4 : a.y + 185); out.available = r.rows; out.unclear.push(...r.bad.map((n) => `Available line ${n}`)); }
  if (c) { const r = readRows(im, { ...c, x: c.x + 6 }, c.y + 190); out.competing = r.rows; out.unclear.push(...r.bad.map((n) => `Competing line ${n}`)); }
  return out;
}
