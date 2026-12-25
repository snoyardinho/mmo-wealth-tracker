// Gold fee per unit you ask for on the Currency Exchange.
// Source: poe2db.tw/us/Currency_Exchange, read 2026-12-24. Unknown items return null.
const exact = {
  'Exalted Orb': 120, 'Chaos Orb': 160, 'Divine Orb': 800,
  'Orb of Augmentation': 20, 'Greater Orb of Augmentation': 60, 'Perfect Orb of Augmentation': 180,
  'Orb of Transmutation': 50, 'Greater Orb of Transmutation': 150, 'Perfect Orb of Transmutation': 450,
  'Regal Orb': 120, 'Omen of Bartering': 120, 'Greater Regal Orb': 360, 'Perfect Regal Orb': 1000,
  'Greater Exalted Orb': 360, 'Perfect Exalted Orb': 1000, 'Greater Chaos Orb': 500, 'Perfect Chaos Orb': 1500,
  'Vaal Orb': 160, 'Orb of Alchemy': 200, 'Orb of Chance': 1000, 'Orb of Annulment': 1000,
  "Artificer's Orb": 1000, 'Fracturing Orb': 1000, "Hinekora's Lock": 6000, 'Mirror of Kalandra': 25000,
  'Cryptic Key': 2500, 'Twilight Reliquary Key': 1000, 'Origin Cradle': 1000, 'Core Destabiliser': 250, "Lesser Jeweller's Orb": 200, "Greater Jeweller's Orb": 600, "Perfect Jeweller's Orb": 1000,
  "Armourer's Scrap": 250, "Blacksmith's Whetstone": 500, "Arcanist's Etcher": 500, "Glassblower's Bauble": 750, "Gemcutter's Prism": 1000,
  'Breach Splinter': 3, Breachstone: 1500, 'Altered Collarbone': 1500, 'Masterwork Rune': 1500,
  'Omen of Corruption': 450, 'Omen of Amelioration': 450, 'Omen of Sinistral Exaltation': 450, 'Omen of Dextral Exaltation': 450,
  'Omen of Homogenising Exaltation': 600, 'Omen of Catalysing Exaltation': 600, 'Omen of Greater Annulment': 920,
  'Omen of Whittling': 800, 'Omen of the Ancients': 250, 'Omen of the Blessed': 800,
  'Omen of Dextral Crystallisation': 800, 'Omen of Sinistral Crystallisation': 800,
  'Fox Idol': 850, 'Rabbit Idol': 850, 'Panther Idol': 1000, 'Hawk Idol': 1000, 'Stoat Idol': 1000,
  'Head of the King': 1500, 'An Audience with the King': 1500, 'Sacred Bloom': 1000, "Kulemak's Invitation": 1500,
  'Weathered Crisis Fragment': 1000, 'Ancient Crisis Fragment': 1000, 'Faded Crisis Fragment': 1000,
  'Flesh Catalyst': 100, 'Neural Catalyst': 100, 'Carapace Catalyst': 100, 'Adaptive Catalyst': 160,
  "Xoph's Catalyst": 260, "Tul's Catalyst": 260, "Esh's Catalyst": 260, "Uul-Netol's Catalyst": 360,
  'Reaver Catalyst': 560, 'Sibilant Catalyst': 560, 'Necrotic Catalyst': 560, "Chayula's Catalyst": 960, 'Skittering Catalyst': 1000,
  'Refined Necrotic Catalyst': 2800, 'Refined Reaver Catalyst': 2800, 'Refined Sibilant Catalyst': 2800,
  'Refined Skittering Catalyst': 4800, 'Refined Adaptive Catalyst': 5000,
};
for (const n of ['Sinistral Alchemy', 'Dextral Alchemy', 'Sinistral Coronation', 'Dextral Coronation', 'Homogenising Coronation', 'Refreshment', 'Resurgence', 'Greater Exaltation', 'Gambling', 'Bartering']) exact[`Omen of ${n}`] = 120;
for (const n of ['Sinistral Erasure', 'Dextral Erasure', 'Sinistral Annulment', 'Dextral Annulment', 'Chance', 'Sanctification', 'Abyssal Echoes', 'the Sovereign', 'the Liege', 'the Blackblooded', 'Putrefaction', 'Light', 'Sinistral Necromancy', 'Dextral Necromancy']) exact[`Omen of ${n}`] = 1000;
for (const n of ['Answered Prayers', 'the Hunt', 'Reinforcements', 'Secret Compartments']) exact[`Omen of ${n}`] = 500;
for (const n of ["Serle's Triumph", "Cadigan's Epiphany", "Astrid's Creativity", "Uhtred's Sidereus", "Kolr's Hunt", "Vorana's Carnage", "Thrud's Might", "Medved's Tending", "Katla's Gloom", "Aldur's Legacy"]) exact[n] = 1500;
for (const n of ['Hysteria', 'Delirium', 'Horror', 'Insanity', 'the Abyss', 'the Breach']) exact[`Essence of ${n}`] = 1000;
for (const n of ['Haste', 'Alacrity', 'the Infinite', 'Seeking', 'Opulence']) exact[`Essence of ${n}`] = 200;
for (const n of ['Haste', 'Alacrity', 'Seeking', 'Opulence', 'Ruin', 'Command']) exact[`Greater Essence of ${n}`] = 500;

const rules = [
  [/^Perfect Essence of /, 1000],
  [/^Gnawed (Jawbone|Rib|Collarbone)$/, 180],
  [/^Preserved (Jawbone|Rib|Collarbone|Cranium|Vertebrae)$/, 540],
  [/^Ancient (Jawbone|Rib|Collarbone)$/, 1500],
  [/^Perfect .+ Rune$/, 1500],
  [/^(Warding|Ancient) Rune of /, 1000],
  [/^.+'s? Rune of /, 1000],
  [/ Soul Core of /, 1000],
  [/^Soul Core of (Atmohua|Cholotl|Zantipi|Azcapa)$/, 1000],
  [/^Soul Core of (Topotante|Tacati|Opiloti)$/, 500],
  [/^Soul Core of /, 850],
  [/^Idol of /, 1000],
  [/^\w+ Idol$/, 500],
  [/^(Ancient )?Potent Liquid /, 1500],
];

export function feeFor(name) {
  if (name in exact) return exact[name];
  for (const [re, fee] of rules) if (re.test(name)) return fee;
  return null;
}
