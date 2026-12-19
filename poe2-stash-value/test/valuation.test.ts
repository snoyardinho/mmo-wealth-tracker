import { describe, expect, it } from "vitest";
import { SHARD_RECIPES, buildPriceTable } from "../shared/pricing";
import { findDuplicateScreenshots, valueInventory } from "../shared/valuation";
import type { InventoryRow } from "../shared/types";
import { currencyFixture } from "./fixture";

const NOW = new Date("2026-12-19T11:00:00Z");
const table = () => buildPriceTable([currencyFixture()], NOW);
let n = 0;
const row = (item: string, quantity: number | null, extra: Partial<InventoryRow> = {}): InventoryRow => ({
  rowId: String(n++), itemKey: `Currency:${item}`, label: item, quantity, status: "confirmed", screenshotId: "s1", ...extra,
});

describe("price table", () => {
  it("converts divine-quoted prices into Exalted with one rate", () => {
    const t = table();
    expect(t.exaltedPerDivine).toBeCloseTo(267.5, 6);
    expect(t.entries.get("Currency:exalted")!.exalted).toBe(1);
    expect(t.entries.get("Currency:divine")!.exalted).toBeCloseTo(267.5, 6);
    expect(t.entries.get("Currency:chaos")!.exalted).toBeCloseTo(0.05222 * 267.5, 9);
    expect(t.warnings).toEqual([]);
  });

  it("caps a thinly traded shard at orb / 10", () => {
    const t = table();
    const shard = t.entries.get("Currency:transmutation-shard")!;
    const orb = t.entries.get("Currency:transmute")!;
    expect(shard.marketExalted!).toBeGreaterThan(orb.exalted! / 10);
    expect(shard.exalted).toBeCloseTo(orb.exalted! / 10, 12);
    expect(shard.adjusted).toBe(true);
    expect(shard.confidence).not.toBe("high");
    for (const r of SHARD_RECIPES) {
      const e = t.entries.get(`Currency:${r.shard}`)!;
      const o = t.entries.get(`Currency:${r.orb}`)!;
      expect(e.exalted!).toBeLessThanOrEqual(o.exalted! / r.ratio + 1e-12);
    }
  });

  it("keeps a shard premium only when the shard market is liquid", () => {
    const ov = currencyFixture();
    const s = ov.data.lines.find((l) => l.id === "regal-shard")!;
    s.volumePrimaryValue = 500; // more volume than the Regal Orb itself
    s.sparkline = { totalChange: 5, data: [0, 5] };
    const e = buildPriceTable([ov], NOW).entries.get("Currency:regal-shard")!;
    expect(e.adjusted).toBe(false);
    expect(e.exalted).toBeCloseTo(0.002337 * 267.5, 9);
    expect(e.confidence).toBe("medium");
  });

  it("never invents a price", () => {
    const e = table().entries.get("Currency:made-up-orb")!;
    expect(e.exalted).toBeNull();
    expect(e.confidence).toBe("none");
  });

  it("flags thin markets and outdated data as low confidence", () => {
    expect(table().entries.get("Currency:vaal-siphoner")!.confidence).toBe("low");
    const old = buildPriceTable([currencyFixture("2026-12-19T01:00:00Z")], NOW);
    expect(old.entries.get("Currency:chaos")!.confidence).toBe("low");
  });
});

describe("valuation", () => {
  it("sums identical items across screenshots once and sorts by value", () => {
    const t = table();
    const v = valueInventory(
      [row("chaos", 20), row("regal", 10, { screenshotId: "s2" }), row("chaos", 5, { screenshotId: "s2" }), row("artificers", 15)],
      t,
    );
    expect(v.rows.map((r) => r.itemKey)).toEqual(["Currency:chaos", "Currency:artificers", "Currency:regal"]);
    const chaos = v.rows[0];
    expect(chaos.quantity).toBe(25);
    expect(chaos.totalExalted).toBeCloseTo(25 * 0.05222 * 267.5, 9);
    const expected = 25 * 0.05222 * 267.5 + 10 * 0.003968 * 267.5 + 15 * 0.004577 * 267.5;
    expect(v.totalExalted).toBeCloseTo(expected, 9);
    expect(v.totalDivine).toBeCloseTo(expected / 267.5, 12);
    expect(v.rows.reduce((s, r) => s + (r.sharePct ?? 0), 0)).toBeCloseTo(100, 9);
    expect(v.itemCount).toBe(50);
  });

  it("does not count rows that need checking or have no quantity", () => {
    const v = valueInventory([row("chaos", 20), row("chaos", 7, { status: "needs_check" }), row("regal", null), row("alch", 2.5)], table());
    expect(v.totalExalted).toBeCloseTo(20 * 0.05222 * 267.5, 9);
    expect(v.pendingRows).toBe(3);
  });

  it("values shards at the capped rate, separate from whole orbs", () => {
    const t = table();
    const v = valueInventory([row("transmute", 3), row("transmutation-shard", 25)], t);
    const orb = t.entries.get("Currency:transmute")!.exalted!;
    expect(v.totalExalted).toBeCloseTo(3 * orb + 25 * (orb / 10), 12);
  });

  it("lists unpriced items without adding them to the total", () => {
    const v = valueInventory([row("made-up-orb", 4), row("chaos", 1)], table());
    expect(v.unpricedItems).toBe(1);
    expect(v.rows[v.rows.length - 1].totalExalted).toBeNull();
    expect(v.totalExalted).toBeCloseTo(0.05222 * 267.5, 9);
  });

  it("spots the same tab uploaded twice", () => {
    const rows = [row("chaos", 20, { screenshotId: "a" }), row("regal", 3, { screenshotId: "a" }),
      row("regal", 3, { screenshotId: "b" }), row("chaos", 20, { screenshotId: "b" })];
    expect(findDuplicateScreenshots(rows)).toEqual([["a", "b"]]);
  });
});
