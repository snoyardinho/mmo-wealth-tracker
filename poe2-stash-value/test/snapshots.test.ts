import { describe, expect, it } from "vitest";
import { buildPriceTable } from "../shared/pricing";
import { compareSnapshots, makeSnapshot } from "../shared/snapshots";
import type { InventoryRow } from "../shared/types";
import { currencyFixture } from "./fixture";

const NOW = new Date("2026-12-19T11:00:00Z");
const rows = (chaos: number): InventoryRow[] => [{ rowId: "1", itemKey: "Currency:chaos", label: "Chaos", quantity: chaos, status: "confirmed", screenshotId: null }];

describe("snapshots", () => {
  it("never stores items without a price", () => {
    const s = makeSnapshot(buildPriceTable([currencyFixture()], NOW), null, true, NOW);
    expect(s.items.find((i) => i.key === "Currency:made-up-orb")).toBeUndefined();
    expect(s.stash).toBeNull();
  });

  it("splits a stash change into price moves and quantity changes", () => {
    const a = makeSnapshot(buildPriceTable([currencyFixture()], NOW), rows(10), true, NOW);
    const ov = currencyFixture("2026-12-20T11:00:00Z");
    ov.data.lines.find((l) => l.id === "chaos")!.primaryValue = 0.05222 * 1.5; // chaos +50%
    ov.data.lines = ov.data.lines.filter((l) => l.id !== "alch");               // alch vanished
    const later = new Date("2026-12-20T11:00:00Z");
    const b = makeSnapshot(buildPriceTable([ov], later), rows(12), true, later);
    const c = compareSnapshots(a, b);
    expect(c.days).toBeCloseTo(1, 9);
    const p0 = 0.05222 * 267.5, p1 = p0 * 1.5;
    expect(c.stash!.before).toBeCloseTo(10 * p0, 9);
    expect(c.stash!.after).toBeCloseTo(12 * p1, 9);
    expect(c.stash!.fromPrices).toBeCloseTo(10 * (p1 - p0), 9);
    expect(c.stash!.fromQuantities).toBeCloseTo(2 * p1, 9);
    expect(c.stash!.fromPrices! + c.stash!.fromQuantities!).toBeCloseTo(c.stash!.change!, 9);
    expect(c.moves.find((m) => m.key === "Currency:chaos")!.changePct).toBeCloseTo(50, 9);
    expect(c.moves.find((m) => m.key === "Currency:alch")!.status).toBe("gone");
  });
});
