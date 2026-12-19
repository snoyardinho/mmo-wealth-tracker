import { describe, expect, it } from "vitest";
import { buildPriceTable } from "../shared/pricing";
import { dailyMoves, drawdown, rankItems, sparkIndex } from "../shared/ranking";
import { currencyFixture } from "./fixture";

describe("ranking", () => {
  it("turns cumulative sparkline % into daily moves", () => {
    const idx = sparkIndex([0, 10, -1]);
    expect(idx).toEqual([1, 1.1, 0.99]);
    const m = dailyMoves(idx);
    expect(m[0]).toBeCloseTo(10, 9);
    expect(m[1]).toBeCloseTo(-10, 9);
    expect(drawdown(idx)).toBeCloseTo(10, 9);
  });

  it("scores 0..100, sorted, and flags thin, crashing or capped items", () => {
    const t = buildPriceTable([currencyFixture()], new Date("2026-12-19T11:00:00Z"));
    const r = rankItems([...t.entries.values()]);
    for (let i = 1; i < r.length; i++) expect(r[i - 1].score).toBeGreaterThanOrEqual(r[i].score);
    for (const x of r) { expect(x.score).toBeGreaterThanOrEqual(0); expect(x.score).toBeLessThanOrEqual(100); }
    const by = (k: string) => r.find((x) => x.key === `Currency:${k}`)!;
    expect(by("vaal-siphoner").flags).toContain("Thin market");
    expect(by("vaal-siphoner").verdict).toBe("avoid");
    expect(by("exalted").flags).toContain("Crashing");
    expect(by("transmutation-shard").flags).toContain("Shard capped");
    expect(r.find((x) => x.key === "Currency:made-up-orb")).toBeUndefined(); // no price, not ranked
    expect(by("divine").score).toBeGreaterThan(by("vaal-siphoner").score);
  });
});

import { easeOfSelling } from "../shared/ranking";
describe("ease of selling", () => {
  it("converts volume into items traded and a label", () => {
    const t = buildPriceTable([currencyFixture()], new Date("2026-12-19T11:00:00Z"));
    const art = rankItems([...t.entries.values()]).find((x) => x.key === "Currency:artificers")!;
    expect(art.unitsTraded).toBeCloseTo(42.38 / 0.004577, 6); // ~9,260 orbs
    expect(art.ease).toBe("ok");
    expect(easeOfSelling(0.5)).toBe("hard");
    expect(easeOfSelling(5000)).toBe("very easy");
  });
});
