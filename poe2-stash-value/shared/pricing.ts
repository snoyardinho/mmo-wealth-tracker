import type { Confidence, OverviewResponse, PriceEntry, PriceTable } from "./types";

/**
 * Shard -> complete orb recipes. Source: poe2wiki "Currency item" (Shards):
 * "A stack of 10 shards becomes an ...". Keys are poe.ninja Currency ids.
 */
export const SHARD_RECIPES: { shard: string; orb: string; ratio: number }[] = [
  { shard: "transmutation-shard", orb: "transmute", ratio: 10 },
  { shard: "regal-shard", orb: "regal", ratio: 10 },
  { shard: "chance-shard", orb: "chance", ratio: 10 },
  { shard: "artificers-shard", orb: "artificers", ratio: 10 },
];

/** Thresholds for confidence, in Divine Orbs of recent traded volume. */
export const VOLUME_LOW_DIV = 1;
export const VOLUME_MEDIUM_DIV = 10;
/** A 7-day move bigger than this (in %) makes the price "volatile". */
export const VOLATILE_7D_PCT = 300;
/** Prices older than this are flagged as outdated. */
export const STALE_AFTER_MS = 3 * 60 * 60 * 1000;

const RANK: Record<Confidence, number> = { none: 0, low: 1, medium: 2, high: 3 };
function lower(a: Confidence, b: Confidence): Confidence {
  return RANK[a] <= RANK[b] ? a : b;
}

function fmt(n: number, d = 2): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: d });
}

/** Approximate 24h change from poe.ninja's 7 daily cumulative % points. */
export function change24hFromSparkline(data: (number | null)[] | undefined): number | null {
  if (!data || data.length < 2) return null;
  const a = data[data.length - 2];
  const b = data[data.length - 1];
  if (a == null || b == null) return null;
  return ((1 + b / 100) / (1 + a / 100) - 1) * 100;
}

/**
 * Exchange rate between the overview's primary currency and Exalted / Divine.
 * core.rates maps currency id -> units of that currency per 1 primary.
 */
export function referenceRates(currency: OverviewResponse): { exPerPrimary: number; divPerPrimary: number } {
  const { primary, rates } = currency.data.core;
  const exPerPrimary = primary === "exalted" ? 1 : rates["exalted"];
  const divPerPrimary = primary === "divine" ? 1 : rates["divine"];
  if (!(exPerPrimary > 0) || !(divPerPrimary > 0)) {
    throw new Error("poe.ninja did not return an Exalted/Divine exchange rate; cannot value the stash.");
  }
  return { exPerPrimary, divPerPrimary };
}

/**
 * Build one consistent price table from the Currency overview (which carries
 * the Exalted/Divine rates) plus any other exchange categories.
 */
export function buildPriceTable(overviews: OverviewResponse[], now: Date = new Date()): PriceTable {
  const currency = overviews.find((o) => o.type === "Currency");
  if (!currency) throw new Error("Currency overview is required for exchange rates.");
  const { exPerPrimary, divPerPrimary } = referenceRates(currency);
  const exaltedPerDivine = exPerPrimary / divPerPrimary;
  const warnings: string[] = [];
  const entries = new Map<string, PriceEntry>();

  for (const ov of overviews) {
    const meta = new Map(ov.data.items.map((i) => [i.id, i]));
    const lines = new Map(ov.data.lines.map((l) => [l.id, l]));
    const updated = ov.sourceUpdatedAt ?? ov.fetchedAt;
    const outdated = now.getTime() - new Date(updated).getTime() > STALE_AFTER_MS;
    if (ov.stale) warnings.push(`${ov.type}: poe.ninja could not be reached, showing the last saved prices (${ov.error ?? "unknown error"}).`);

    for (const item of ov.data.items) {
      const line = lines.get(item.id);
      const reasons: string[] = [];
      let confidence: Confidence = "high";
      let exalted: number | null = null;
      let volumeDivine: number | null = null;
      let change7d: number | null = null;
      let change24h: number | null = null;

      if (!line || line.primaryValue == null || !(line.primaryValue > 0)) {
        confidence = "none";
        reasons.push("poe.ninja has no price for this item in this league.");
      } else {
        exalted = line.primaryValue * exPerPrimary;
        volumeDivine = line.volumePrimaryValue != null ? line.volumePrimaryValue / divPerPrimary : null;
        change7d = line.sparkline?.totalChange ?? null;
        change24h = change24hFromSparkline(line.sparkline?.data);
        if (volumeDivine == null) {
          confidence = lower(confidence, "low");
          reasons.push("No trading volume reported.");
        } else if (volumeDivine < VOLUME_LOW_DIV) {
          confidence = lower(confidence, "low");
          reasons.push(`Very thin market: only ${fmt(volumeDivine, 3)} Divine of recent trade volume.`);
        } else if (volumeDivine < VOLUME_MEDIUM_DIV) {
          confidence = lower(confidence, "medium");
          reasons.push(`Small market: ${fmt(volumeDivine)} Divine of recent trade volume.`);
        }
        const data = line.sparkline?.data;
        if (data && data.length > 0 && data[data.length - 1] == null) {
          confidence = lower(confidence, "low");
          reasons.push("No recent data point in the price history.");
        }
        if (change7d != null && Math.abs(change7d) > VOLATILE_7D_PCT) {
          confidence = lower(confidence, "medium");
          reasons.push(`Volatile: price moved ${fmt(change7d, 0)}% in 7 days.`);
        }
      }
      if (outdated && confidence !== "none") {
        confidence = lower(confidence, "low");
        reasons.push(`Price data is older than ${STALE_AFTER_MS / 3600000} hours.`);
      }
      if (ov.stale && confidence !== "none") reasons.push("Served from cache because poe.ninja failed.");

      const key = `${ov.type}:${item.id}`;
      entries.set(key, {
        key,
        id: item.id,
        type: ov.type,
        name: meta.get(item.id)?.name ?? item.id,
        image: item.image ?? null,
        category: item.category ?? null,
        exalted,
        divine: exalted != null ? exalted / exaltedPerDivine : null,
        marketExalted: exalted,
        volumeDivine,
        change7d,
        change24h,
        sparklineData: line?.sparkline?.data ?? [],
        confidence,
        reasons,
        adjusted: false,
      });
    }
  }

  // Sanity check: the Exalted line must come out at ~1 Exalted.
  const ex = entries.get("Currency:exalted");
  if (ex?.exalted != null && Math.abs(ex.exalted - 1) > 0.05) {
    warnings.push(`Rate check failed: Exalted Orb prices at ${fmt(ex.exalted, 4)} Exalted (expected 1). Values may be off.`);
  }
  if (ex) {
    ex.exalted = 1; // by definition
    ex.divine = 1 / exaltedPerDivine;
  }
  const div = entries.get("Currency:divine");
  if (div) {
    div.exalted = exaltedPerDivine;
    div.divine = 1;
  }

  applyShardCaps(entries);

  return {
    league: currency.league,
    exaltedPerDivine,
    entries,
    warnings,
    fetchedAt: currency.fetchedAt,
    sourceUpdatedAt: currency.sourceUpdatedAt,
    stale: overviews.some((o) => o.stale),
  };
}

/**
 * A shard is never worth more than orb / ratio unless the shard market itself
 * is liquid (high confidence) AND trades at least as much volume as the orb.
 * A shard with no price of its own is valued at orb / ratio.
 */
export function applyShardCaps(entries: Map<string, PriceEntry>): void {
  for (const r of SHARD_RECIPES) {
    const shard = entries.get(`Currency:${r.shard}`);
    const orb = entries.get(`Currency:${r.orb}`);
    if (!shard || !orb || orb.exalted == null) continue;
    const cap = orb.exalted / r.ratio;
    const exPerDiv = orb.exalted / (orb.divine ?? NaN);
    if (shard.exalted == null) {
      shard.exalted = cap;
      shard.divine = cap / exPerDiv;
      shard.confidence = lower(orb.confidence, "medium");
      shard.adjusted = true;
      shard.reasons = [`No shard price; valued as 1/${r.ratio} of ${orb.name}.`, ...orb.reasons];
      continue;
    }
    if (shard.exalted > cap) {
      const premiumBacked =
        shard.confidence === "high" &&
        shard.volumeDivine != null &&
        orb.volumeDivine != null &&
        shard.volumeDivine >= orb.volumeDivine;
      const pct = (shard.exalted / cap - 1) * 100;
      if (premiumBacked) {
        shard.confidence = lower(shard.confidence, "medium");
        shard.reasons.push(`Trades ${fmt(pct, 0)}% above 1/${r.ratio} of ${orb.name}; kept because the shard market is liquid.`);
      } else {
        shard.exalted = cap;
        shard.divine = cap / exPerDiv;
        shard.adjusted = true;
        shard.confidence = lower(lower(shard.confidence, orb.confidence), "medium");
        shard.reasons.push(
          `Listed ${fmt(pct, 0)}% above 1/${r.ratio} of ${orb.name} without enough volume to back it; capped at ${r.ratio} shards = 1 orb.`,
        );
      }
    }
  }
}
