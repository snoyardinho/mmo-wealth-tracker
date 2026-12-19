// Shapes of the poe.ninja PoE2 exchange overview (see https://poe.ninja/docs/api).
export interface NinjaItem {
  id: string;
  name: string;
  image?: string;
  category?: string;
  detailsId?: string;
}

export interface NinjaLine {
  id: string;
  primaryValue: number | null;
  volumePrimaryValue?: number | null;
  maxVolumeCurrency?: string | null;
  maxVolumeRate?: number | null;
  sparkline?: { totalChange?: number | null; data?: (number | null)[] } | null;
}

export interface ExchangeOverview {
  core: { items: NinjaItem[]; rates: Record<string, number>; primary: string; secondary?: string };
  lines: NinjaLine[];
  items: NinjaItem[];
}

/** What the backend returns for one overview request. */
export interface OverviewResponse {
  league: string;
  type: string;
  data: ExchangeOverview;
  fetchedAt: string; // when our backend last got a fresh copy from poe.ninja
  sourceUpdatedAt: string | null; // Last-Modified from poe.ninja, if it sent one
  stale: boolean; // true when poe.ninja failed and we are serving the last good copy
  error?: string;
}

export type Confidence = "high" | "medium" | "low" | "none";

export interface PriceEntry {
  key: string; // `${type}:${id}`, unique across categories
  id: string;
  type: string;
  name: string;
  image: string | null;
  category: string | null;
  /** Value of one item in Exalted Orbs, or null when there is no usable price. */
  exalted: number | null;
  divine: number | null;
  /** Raw market value before any shard cap, in Exalted. */
  marketExalted: number | null;
  volumeDivine: number | null;
  change7d: number | null;
  change24h: number | null;
  /** poe.ninja daily points: cumulative % change over the last 7 days. */
  sparklineData: (number | null)[];
  confidence: Confidence;
  reasons: string[];
  adjusted: boolean;
}

export interface PriceTable {
  league: string;
  exaltedPerDivine: number;
  entries: Map<string, PriceEntry>;
  warnings: string[];
  fetchedAt: string;
  sourceUpdatedAt: string | null;
  stale: boolean;
}

export type RowStatus = "confirmed" | "needs_check";

export interface InventoryRow {
  rowId: string;
  /** PriceEntry.key, or null if the item has not been identified. */
  itemKey: string | null;
  label: string; // name shown to the user (what was recognised or typed)
  quantity: number | null; // null = could not be read; never guessed
  status: RowStatus;
  screenshotId: string | null;
  note?: string;
  candidates?: string[]; // other item keys the recogniser could not rule out
}
