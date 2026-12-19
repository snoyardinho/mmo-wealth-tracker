import type { Confidence, InventoryRow, PriceTable } from "./types";
import { valueInventory } from "./valuation";

export interface SnapshotItem {
  key: string;
  name: string;
  image: string | null;
  exalted: number;
  volumeDivine: number | null;
  confidence: Confidence;
}

export interface Snapshot {
  id: string; // e.g. 2026-12-19T12-10-00Z
  takenAt: string;
  league: string;
  exaltedPerDivine: number;
  auto: boolean;
  items: SnapshotItem[];
  stash: { totalExalted: number; totalDivine: number; reliableExalted: number; holdings: { key: string; quantity: number; valueExalted: number | null }[] } | null;
}

export interface SnapshotSummary {
  id: string;
  takenAt: string;
  league: string;
  auto: boolean;
  exaltedPerDivine: number;
  stashExalted: number | null;
  stashDivine: number | null;
  itemCount: number;
}

export function makeSnapshot(prices: PriceTable, rows: InventoryRow[] | null, auto: boolean, now = new Date()): Snapshot {
  const items: SnapshotItem[] = [];
  for (const e of prices.entries.values()) {
    if (e.exalted == null) continue; // never store invented prices
    items.push({ key: e.key, name: e.name, image: e.image, exalted: e.exalted, volumeDivine: e.volumeDivine, confidence: e.confidence });
  }
  let stash: Snapshot["stash"] = null;
  if (rows && rows.length) {
    const v = valueInventory(rows, prices);
    stash = {
      totalExalted: v.totalExalted,
      totalDivine: v.totalDivine,
      reliableExalted: v.reliableExalted,
      holdings: v.rows.map((r) => ({ key: r.itemKey, quantity: r.quantity, valueExalted: r.totalExalted })),
    };
  }
  const takenAt = now.toISOString();
  return { id: takenAt.replace(/[:.]/g, "-"), takenAt, league: prices.league, exaltedPerDivine: prices.exaltedPerDivine, auto, items, stash };
}

export function summarize(s: Snapshot): SnapshotSummary {
  return {
    id: s.id, takenAt: s.takenAt, league: s.league, auto: s.auto, exaltedPerDivine: s.exaltedPerDivine,
    stashExalted: s.stash?.totalExalted ?? null, stashDivine: s.stash?.totalDivine ?? null, itemCount: s.items.length,
  };
}

export interface ItemMove {
  key: string;
  name: string;
  image: string | null;
  before: number | null;
  after: number | null;
  changePct: number | null;
  volBefore: number | null;
  volAfter: number | null;
  volChangePct: number | null;
  status: "both" | "new" | "gone";
  lowConfidence: boolean;
}

export interface Comparison {
  days: number;
  divineMovePct: number; // how Divine moved against Exalted
  stash: { before: number | null; after: number | null; change: number | null; changePct: number | null; fromPrices: number | null; fromQuantities: number | null } | null;
  moves: ItemMove[];
  market: { up: number; down: number; flat: number; medianPct: number | null };
}

const pctChange = (a: number | null, b: number | null) => (a != null && b != null && a > 0 ? (b / a - 1) * 100 : null);

/** Compare an older snapshot `a` with a newer one `b`. Prices in Exalted. */
export function compareSnapshots(a: Snapshot, b: Snapshot): Comparison {
  const A = new Map(a.items.map((i) => [i.key, i]));
  const B = new Map(b.items.map((i) => [i.key, i]));
  const moves: ItemMove[] = [];
  for (const key of new Set([...A.keys(), ...B.keys()])) {
    const x = A.get(key), y = B.get(key);
    const base = y ?? x!;
    moves.push({
      key, name: base.name, image: base.image,
      before: x?.exalted ?? null, after: y?.exalted ?? null, changePct: pctChange(x?.exalted ?? null, y?.exalted ?? null),
      volBefore: x?.volumeDivine ?? null, volAfter: y?.volumeDivine ?? null, volChangePct: pctChange(x?.volumeDivine ?? null, y?.volumeDivine ?? null),
      status: x && y ? "both" : y ? "new" : "gone",
      lowConfidence: [x?.confidence, y?.confidence].some((c) => c === "low" || c === "none"),
    });
  }
  const changes = moves.map((m) => m.changePct).filter((c): c is number => c != null).sort((p, q) => p - q);
  const median = changes.length ? changes[Math.floor(changes.length / 2)] : null;

  let stash: Comparison["stash"] = null;
  if (a.stash || b.stash) {
    const before = a.stash?.totalExalted ?? null, after = b.stash?.totalExalted ?? null;
    // Split the change: what came from price moves (old holdings at new prices) vs from holding more/less.
    let fromPrices: number | null = null, fromQuantities: number | null = null;
    if (a.stash && b.stash && before != null && after != null) {
      let oldAtNew = 0;
      for (const h of a.stash.holdings) {
        const p = B.get(h.key)?.exalted;
        oldAtNew += p != null ? p * h.quantity : h.valueExalted ?? 0;
      }
      fromPrices = oldAtNew - before;
      fromQuantities = after - oldAtNew;
    }
    stash = { before, after, change: before != null && after != null ? after - before : null, changePct: pctChange(before, after), fromPrices, fromQuantities };
  }

  return {
    days: (new Date(b.takenAt).getTime() - new Date(a.takenAt).getTime()) / 86400000,
    divineMovePct: (b.exaltedPerDivine / a.exaltedPerDivine - 1) * 100,
    stash,
    moves,
    market: {
      up: changes.filter((c) => c > 1).length,
      down: changes.filter((c) => c < -1).length,
      flat: changes.filter((c) => Math.abs(c) <= 1).length,
      medianPct: median,
    },
  };
}
