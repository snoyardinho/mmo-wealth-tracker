import type { Confidence, InventoryRow, PriceEntry, PriceTable } from "./types";

export interface ValuedRow {
  itemKey: string;
  name: string;
  image: string | null;
  quantity: number;
  unitExalted: number | null;
  totalExalted: number | null;
  totalDivine: number | null;
  sharePct: number | null;
  confidence: Confidence;
  reasons: string[];
  adjusted: boolean;
  sourceRows: number;
}

export interface Valuation {
  rows: ValuedRow[]; // sorted by total value, highest first; unpriced at the bottom
  totalExalted: number;
  totalDivine: number;
  /** Only items with high or medium confidence prices. */
  reliableExalted: number;
  reliableDivine: number;
  itemCount: number; // sum of quantities of counted items
  distinctItems: number;
  pendingRows: number; // rows waiting for the user to check
  unpricedItems: number;
  problems: string[];
}

/** Quantities must be whole, non-negative, finite numbers. */
export function isValidQuantity(q: unknown): q is number {
  return typeof q === "number" && Number.isInteger(q) && q >= 0 && q <= 10_000_000;
}

/**
 * Value an inventory. Only confirmed rows with an identified item and a valid
 * quantity are counted. Rows for the same item are summed once, never twice.
 */
export function valueInventory(rows: InventoryRow[], prices: PriceTable): Valuation {
  const problems: string[] = [];
  const byItem = new Map<string, { qty: number; n: number }>();
  let pending = 0;
  for (const r of rows) {
    if (r.status !== "confirmed" || !r.itemKey || !isValidQuantity(r.quantity)) {
      pending++;
      continue;
    }
    const cur = byItem.get(r.itemKey) ?? { qty: 0, n: 0 };
    cur.qty += r.quantity;
    cur.n++;
    byItem.set(r.itemKey, cur);
  }

  const out: ValuedRow[] = [];
  let totalEx = 0;
  let reliableEx = 0;
  let count = 0;
  let unpriced = 0;
  for (const [key, { qty, n }] of byItem) {
    if (qty === 0) continue;
    const p: PriceEntry | undefined = prices.entries.get(key);
    count += qty;
    if (!p || p.exalted == null) {
      unpriced++;
      out.push({
        itemKey: key, name: p?.name ?? key, image: p?.image ?? null, quantity: qty,
        unitExalted: null, totalExalted: null, totalDivine: null, sharePct: null,
        confidence: "none", reasons: p?.reasons ?? ["Not in the selected price categories."],
        adjusted: false, sourceRows: n,
      });
      continue;
    }
    const total = p.exalted * qty;
    totalEx += total;
    if (p.confidence === "high" || p.confidence === "medium") reliableEx += total;
    out.push({
      itemKey: key, name: p.name, image: p.image, quantity: qty, unitExalted: p.exalted,
      totalExalted: total, totalDivine: total / prices.exaltedPerDivine, sharePct: null,
      confidence: p.confidence, reasons: p.reasons, adjusted: p.adjusted, sourceRows: n,
    });
  }

  for (const r of out) if (r.totalExalted != null) r.sharePct = totalEx > 0 ? (r.totalExalted / totalEx) * 100 : 0;
  out.sort((a, b) => (b.totalExalted ?? -1) - (a.totalExalted ?? -1) || a.name.localeCompare(b.name));

  // Self-check: the parts must add up to the whole.
  const sum = out.reduce((s, r) => s + (r.totalExalted ?? 0), 0);
  if (Math.abs(sum - totalEx) > 1e-6 * Math.max(1, totalEx)) problems.push("Internal check failed: row totals do not add up.");
  if (pending > 0) problems.push(`${pending} row(s) need your check and are not counted yet.`);

  return {
    rows: out,
    totalExalted: totalEx,
    totalDivine: totalEx / prices.exaltedPerDivine,
    reliableExalted: reliableEx,
    reliableDivine: reliableEx / prices.exaltedPerDivine,
    itemCount: count,
    distinctItems: out.length,
    pendingRows: pending,
    unpricedItems: unpriced,
    problems,
  };
}

/**
 * Two screenshots with exactly the same recognised items and quantities are
 * almost certainly the same tab taken twice. Returns pairs of screenshot ids.
 */
export function findDuplicateScreenshots(rows: InventoryRow[]): [string, string][] {
  const sig = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.screenshotId) continue;
    const list = sig.get(r.screenshotId) ?? [];
    list.push(`${r.itemKey ?? r.label}=${r.quantity ?? "?"}`);
    sig.set(r.screenshotId, list);
  }
  const seen = new Map<string, string>();
  const dups: [string, string][] = [];
  for (const [id, list] of sig) {
    if (list.length < 2) continue;
    const s = [...list].sort().join("|");
    const prev = seen.get(s);
    if (prev) dups.push([prev, id]);
    else seen.set(s, id);
  }
  return dups;
}
