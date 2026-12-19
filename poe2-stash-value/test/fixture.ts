import type { OverviewResponse } from "../shared/types";
// Trimmed copy of the real poe.ninja PoE2 Currency overview for
// "Conquerors of Wraeclast", fetched 2026-12-19.
const L = (id: string, primaryValue: number | null, volumePrimaryValue: number, data: (number | null)[]) => ({
  id, primaryValue, volumePrimaryValue, sparkline: { totalChange: data[data.length - 1], data },
});
export function currencyFixture(fetchedAt = "2026-12-19T10:50:00Z"): OverviewResponse {
  const names: Record<string, string> = {
    divine: "Divine Orb", exalted: "Exalted Orb", chaos: "Chaos Orb", transmute: "Orb of Transmutation",
    "transmutation-shard": "Transmutation Shard", regal: "Regal Orb", "regal-shard": "Regal Shard",
    chance: "Orb of Chance", "chance-shard": "Chance Shard", artificers: "Artificer's Orb",
    "artificers-shard": "Artificer's Shard", alch: "Orb of Alchemy", "vaal-siphoner": "Vaal Siphoner",
    "made-up-orb": "Unpriced Orb",
  };
  return {
    league: "Conquerors of Wraeclast", type: "Currency", fetchedAt, sourceUpdatedAt: null, stale: false,
    data: {
      core: { items: [], rates: { exalted: 267.5, chaos: 19.15 }, primary: "divine", secondary: "chaos" },
      lines: [
        L("divine", 1, 172628, [-6.78, -7.09]),
        L("exalted", 0.003738, 14387, [-79.36, -80.22]),
        L("chaos", 0.05222, 172628, [1.83, 7.16]),
        L("transmute", 0.0009696, 23.56, [-64.29, -68.52]),
        L("transmutation-shard", 0.003738, 0.005608, [600.0, 687.5]),
        L("regal", 0.003968, 104.4, [-37.03, -35.15]),
        L("regal-shard", 0.002337, 0.006231, [110.0, 462.5]),
        L("chance", 0.04492, 489.9, [26.65, 15.13]),
        L("chance-shard", 0.00325, 0.6349, [269.0, 184.2]),
        L("artificers", 0.004577, 42.38, [-77.51, -78.09]),
        L("artificers-shard", 0.003019, 0.09159, [167.6, 213.0]),
        L("alch", 0.005214, 378.4, [45.64, -38.99]),
        L("vaal-siphoner", 0.004513, 0.06093, [-69.21, -84.88]),
      ],
      items: Object.entries(names).map(([id, name]) => ({ id, name, category: "Currency" })),
    },
  };
}
