// Identifies a stash slot by comparing it with poe.ninja's item icons.
// No guessing: if the best match is not clearly better than the runner-up,
// or several items share the same icon, the slot is marked "needs check".
import type { PriceEntry } from "../../shared/types";

const S = 32; // comparison size in pixels
const SCALES = [0.75, 0.85, 0.95];
const BG = "#0e0e0e"; // stash slots are near-black

export const MATCH_MAX_DISTANCE = 0.11;
/** Runner-up (a different icon) must be at least this much further away. */
export const MATCH_MIN_MARGIN = 0.012;
export const MATCH_MIN_RATIO = 1.2;

export interface RefIcon {
  key: string;
  name: string;
  image: string;
  vecs: Float32Array[];
}

export interface IconResult {
  empty: boolean;
  key: string | null; // null = not sure
  distance: number;
  margin: number;
  candidates: string[]; // keys that could not be ruled out
  reason?: string;
}

function canvas(w = S, h = S) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

/** Ignore the top-left corner, where the stack number sits. */
function masked(x: number, y: number) {
  return x < S * 0.55 && y < S * 0.38;
}

function toVec(ctx: CanvasRenderingContext2D): Float32Array {
  const d = ctx.getImageData(0, 0, S, S).data;
  const v = new Float32Array(S * S * 3);
  let i = 0;
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const p = (y * S + x) * 4;
      if (masked(x, y)) {
        v[i++] = NaN; v[i++] = NaN; v[i++] = NaN;
      } else {
        v[i++] = d[p] / 255; v[i++] = d[p + 1] / 255; v[i++] = d[p + 2] / 255;
      }
    }
  return v;
}

function distance(a: Float32Array, b: Float32Array): number {
  let s = 0, n = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (Number.isNaN(x)) continue;
    s += Math.abs(x - b[i]);
    n++;
  }
  return s / n;
}

async function loadBitmap(url: string): Promise<ImageBitmap> {
  const r = await fetch(`/api/icon?url=${encodeURIComponent(url)}`);
  if (!r.ok) throw new Error(`icon ${r.status}`);
  return createImageBitmap(await r.blob());
}

let refCache: { sig: string; refs: RefIcon[] } | null = null;

export async function loadReferenceIcons(entries: PriceEntry[], onProgress?: (done: number, total: number) => void): Promise<RefIcon[]> {
  const withImg = entries.filter((e) => e.image);
  const sig = withImg.map((e) => e.key).join(",");
  if (refCache?.sig === sig) return refCache.refs;
  const byUrl = new Map<string, ImageBitmap | null>();
  let done = 0;
  const urls = [...new Set(withImg.map((e) => e.image!))];
  await Promise.all(
    urls.map(async (u) => {
      try {
        byUrl.set(u, await loadBitmap(u));
      } catch {
        byUrl.set(u, null);
      }
      onProgress?.(++done, urls.length);
    }),
  );
  const refs: RefIcon[] = [];
  for (const e of withImg) {
    const bmp = byUrl.get(e.image!);
    if (!bmp) continue;
    const vecs = SCALES.map((sc) => {
      const c = canvas();
      const ctx = c.getContext("2d", { willReadFrequently: true })!;
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, S, S);
      const w = S * sc;
      ctx.drawImage(bmp, (S - w) / 2, (S - w) / 2, w, w);
      return toVec(ctx);
    });
    refs.push({ key: e.key, name: e.name, image: e.image!, vecs });
  }
  refCache = { sig, refs };
  return refs;
}

/** Cut one slot out of the screenshot and normalise it to S x S. */
export function slotVector(src: CanvasImageSource, x: number, y: number, w: number, h: number): { vec: Float32Array; empty: boolean } {
  const c = canvas();
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  const inset = 0.04;
  ctx.drawImage(src, x + w * inset, y + h * inset, w * (1 - 2 * inset), h * (1 - 2 * inset), 0, 0, S, S);
  const d = ctx.getImageData(0, 0, S, S).data;
  let sum = 0, sum2 = 0;
  for (let p = 0; p < d.length; p += 4) {
    const l = (0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]) / 255;
    sum += l;
    sum2 += l * l;
  }
  const n = d.length / 4;
  const mean = sum / n;
  const sd = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
  return { vec: toVec(ctx), empty: sd < 0.045 && mean < 0.2 };
}

export function matchSlot(vec: Float32Array, empty: boolean, refs: RefIcon[]): IconResult {
  if (empty) return { empty: true, key: null, distance: 0, margin: 0, candidates: [] };
  const scored = refs
    .map((r) => ({ r, d: Math.min(...r.vecs.map((v) => distance(vec, v))) }))
    .sort((a, b) => a.d - b.d);
  if (scored.length === 0) return { empty: false, key: null, distance: 1, margin: 0, candidates: [], reason: "No reference icons loaded." };
  const best = scored[0];
  const sameIcon = scored.filter((s) => s.r.image === best.r.image).map((s) => s.r.key);
  const runnerUp = scored.find((s) => s.r.image !== best.r.image);
  const margin = runnerUp ? runnerUp.d - best.d : 1;
  const close = scored.filter((s) => s.d - best.d < MATCH_MIN_MARGIN).map((s) => s.r.key);
  const candidates = [...new Set([...sameIcon, ...close])].slice(0, 6);
  if (best.d > MATCH_MAX_DISTANCE)
    return { empty: false, key: null, distance: best.d, margin, candidates, reason: "Icon does not clearly match any priced item." };
  if (margin < MATCH_MIN_MARGIN || (runnerUp && runnerUp.d / Math.max(best.d, 1e-6) < MATCH_MIN_RATIO))
    return { empty: false, key: best.r.key, distance: best.d, margin, candidates, reason: "Looks similar to other items; please confirm." };
  if (sameIcon.length > 1) {
    // Default to the plain version (shortest name, e.g. "Regal Orb"), but still ask.
    const plain = scored.filter((s) => s.r.image === best.r.image).sort((a, b) => a.r.name.length - b.r.name.length)[0];
    return { empty: false, key: plain.r.key, distance: best.d, margin, candidates: sameIcon, reason: "Several items share this icon (e.g. normal / Greater / Perfect); please pick the right one." };
  }
  return { empty: false, key: best.r.key, distance: best.d, margin, candidates: [] };
}
