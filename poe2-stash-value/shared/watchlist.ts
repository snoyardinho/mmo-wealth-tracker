// Starting watchlist, 2026-12-19. Picked from how each item moved in the last league
// (Runes of Aldur): x30/x60/x90 = price at day 30/60/90 divided by the day-7 price, in Divine.
export interface WatchItem { group: "high" | "low"; key: string; name: string; x30: number; x60: number; x90: number; peakDay: number }
export const WATCHLIST_STARTED = "2026-12-19";
export const WATCHLIST: WatchItem[] = [
  { group: "high", key: "Currency:hinekoras-lock", name: "Hinekora's Lock", x30: 7.5, x60: 9.4, x90: 13.51, peakDay: 102 },
  { group: "high", key: "Currency:fracturing-orb", name: "Fracturing Orb", x30: 9.13, x60: 10.89, x90: 8.56, peakDay: 41 },
  { group: "high", key: "Fragments:kulemaks-invitation", name: "Kulemak's Invitation", x30: 11.94, x60: 19.1, x90: 13.09, peakDay: 49 },
  { group: "high", key: "Ritual:omen-of-whittling", name: "Omen of Whittling", x30: 2.94, x60: 4.43, x90: 3.53, peakDay: 107 },
  { group: "high", key: "Ritual:omen-of-sinistral-annulment", name: "Omen of Sinistral Annulment", x30: 2.74, x60: 3.68, x90: 2.85, peakDay: 192 },
  { group: "high", key: "Fragments:faded-crisis-fragment", name: "Faded Crisis Fragment", x30: 5.88, x60: 7.21, x90: 6.13, peakDay: 98 },
  { group: "high", key: "Currency:vaal-catalysing-infuser", name: "Vaal Catalysing Infuser", x30: 5.28, x60: 8.54, x90: 6.68, peakDay: 103 },
  { group: "high", key: "Currency:architects-orb", name: "Architect's Orb", x30: 7.06, x60: 10.98, x90: 12.22, peakDay: 191 },
  { group: "high", key: "LineageSupportGems:khatals-rejuvenation", name: "Khatal's Rejuvenation", x30: 3.71, x60: 4.46, x90: 3.47, peakDay: 116 },
  { group: "high", key: "Currency:crystallised-corruption", name: "Crystallised Corruption", x30: 2.53, x60: 4.34, x90: 6.54, peakDay: 182 },
  { group: "high", key: "LineageSupportGems:seraphs-heart", name: "Seraph's Heart", x30: 25.59, x60: 45.48, x90: 40.84, peakDay: 87 },
  { group: "high", key: "LineageSupportGems:her-declaration", name: "Her Declaration", x30: 10.84, x60: 18.21, x90: 12.61, peakDay: 43 },
  { group: "high", key: "SoulCores:jiquanis-thesis", name: "Jiquani's Thesis", x30: 10.06, x60: 17.79, x90: 15.57, peakDay: 51 },
  { group: "high", key: "LineageSupportGems:uhtreds-exodus", name: "Uhtred's Exodus", x30: 9.61, x60: 15.09, x90: 12.47, peakDay: 107 },
  { group: "high", key: "LineageSupportGems:atziris-communion", name: "Atziri's Communion", x30: 6.51, x60: 4.35, x90: 3.8, peakDay: 28 },
  { group: "low", key: "Abyss:preserved-cranium", name: "Preserved Cranium", x30: 8.31, x60: 26.96, x90: 21.48, peakDay: 67 },
  { group: "low", key: "Currency:core-destabiliser", name: "Core Destabiliser", x30: 6.76, x60: 13.36, x90: 12.97, peakDay: 48 },
  { group: "low", key: "Fragments:cowardly-fate", name: "Cowardly Fate", x30: 4.33, x60: 7.38, x90: 8.41, peakDay: 81 },
  { group: "low", key: "Fragments:deadly-fate", name: "Deadly Fate", x30: 4.3, x60: 7.37, x90: 8.39, peakDay: 81 },
  { group: "low", key: "Breach:refined-reaver-catalyst", name: "Refined Reaver Catalyst", x30: 2.91, x60: 4.85, x90: 2.79, peakDay: 106 },
  { group: "low", key: "Breach:skittering-catalyst", name: "Skittering Catalyst", x30: 7.37, x60: 2.73, x90: 1.18, peakDay: 109 },
  { group: "low", key: "Breach:sibilant-catalyst", name: "Sibilant Catalyst", x30: 3.16, x60: 2.66, x90: 1.28, peakDay: 39 },
  { group: "low", key: "Currency:vaal-armourers-infuser", name: "Vaal Armourer's Infuser", x30: 1.71, x60: 2.79, x90: 1.65, peakDay: 126 },
  { group: "low", key: "Currency:greater-chaos-orb", name: "Greater Chaos Orb", x30: 1.7, x60: 1.92, x90: 1.55, peakDay: 190 },
  { group: "low", key: "Currency:chaos", name: "Chaos Orb", x30: 1.67, x60: 1.86, x90: 1.5, peakDay: 192 },
  { group: "low", key: "Currency:annul", name: "Orb of Annulment", x30: 1.91, x60: 1.47, x90: 1.21, peakDay: 40 },
  { group: "low", key: "Ritual:omen-of-sinistral-exaltation", name: "Omen of Sinistral Exaltation", x30: 1.11, x60: 1.14, x90: 1.05, peakDay: 191 },
  { group: "low", key: "Ritual:omen-of-dextral-crystallisation", name: "Omen of Dextral Crystallisation", x30: 1.06, x60: 1.22, x90: 1.01, peakDay: 192 },
  { group: "low", key: "Ritual:omen-of-bartering", name: "Omen of Bartering", x30: 0.76, x60: 0.94, x90: 1.05, peakDay: 192 },
  { group: "low", key: "Currency:perfect-orb-of-augmentation", name: "Perfect Orb of Augmentation", x30: 0.91, x60: 1.21, x90: 0.51, peakDay: 133 },
];
export const WATCHLIST_TYPES = [...new Set(WATCHLIST.map((w) => w.key.split(":")[0]))];
