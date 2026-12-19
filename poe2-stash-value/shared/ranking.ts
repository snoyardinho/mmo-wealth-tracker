import type { PriceEntry } from "./types";

export type Verdict = "trade" | "keep" | "watch" | "avoid";

export type Ease = "very easy" | "easy" | "ok" | "slow" | "hard";

/** Ease of selling from recent traded value in Divine. */
export function easeOfSelling(volumeDivine: number | null): Ease {
  if (volumeDivine == null || volumeDivine < 1) return "hard";
  if (volumeDivine < 10) return "slow";
  if (volumeDivine < 100) return "ok";
  if (volumeDivine < 1000) return "easy";
  return "very easy";
}
export const EASE_ORDER: Ease[] = ["hard", "slow", "ok", "easy", "very easy"];
/** Assumed share of the market one player can sell into without pushing the price. */
export const SELL_SHARE = 0.1;

export interface RankedItem {
  key: string;
  name: string;
  image: string | null;
  type: string;
  exalted: number;
  volumeDivine: number | null;
  change24h: number | null;
  change7d: number | null;
  /** Standard deviation of day-to-day % moves over the last 7 days. */
  volatility: number | null;
  /** Share of days the price went up (0..1). */
  upDays: number | null;
  /** Biggest drop from a 7-day high to a later low, in %. */
  maxDrawdown: number | null;
  /** Estimated number of items behind the volume: volume value / price. */
  unitsTraded: number | null;
  ease: Ease;
  easeScore: number; // 0..100, from volume only
  score: number; // 0..100
  parts: { liquidity: number; trend: number; stability: number; value: number };
  verdict: Verdict;
  flags: string[];
  why: string;
}

/** Turn poe.ninja's cumulative % sparkline into an index (start = 1). */
export function sparkIndex(data: (number | null)[] | undefined): number[] {
  return (data ?? []).filter((x): x is number => x != null).map((p) => 1 + p / 100);
}

export function dailyMoves(idx: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < idx.length; i++) if (idx[i - 1] > 0) out.push((idx[i] / idx[i - 1] - 1) * 100);
  return out;
}

function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

export function drawdown(idx: number[]): number {
  let peak = -Infinity, worst = 0;
  for (const v of idx) {
    peak = Math.max(peak, v);
    if (peak > 0) worst = Math.min(worst, (v / peak - 1) * 100);
  }
  return -worst;
}

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));

/** Thresholds, kept in one place so the UI can explain them. */
export const RANK_RULES = {
  thinVolumeDiv: 1,
  liquidVolumeDiv: 10,
  deepVolumeDiv: 1000,
  volatileDailyPct: 25,
  wildDailyPct: 60,
  crash7dPct: -40,
  spike24hPct: 50,
  runUp7dPct: 200,
  keepMax7dPct: 50,
  minTradeEx: 0.05,
};

/**
 * Scores each priced item on four parts (0..1 each):
 *  - liquidity: traded volume (log scale, 1 div -> 0, 1000 div -> 1)
 *  - trend: 7-day direction, trusted more when moves were steady (up-day share)
 *  - stability: low day-to-day volatility and small drawdown
 *  - value: price per item, since cheap items cost more time per Exalted
 * Score = 35% liquidity + 25% trend + 25% stability + 15% value, then capped by flags.
 */
export function rankItems(entries: PriceEntry[]): RankedItem[] {
  const R = RANK_RULES;
  const out: RankedItem[] = [];
  for (const e of entries) {
    if (e.exalted == null || e.confidence === "none") continue;
    const idx = sparkIndex(e.sparklineData);
    const moves = dailyMoves(idx);
    const volatility = moves.length >= 2 ? stdev(moves) : null;
    const upDays = moves.length ? moves.filter((m) => m > 0).length / moves.length : null;
    const maxDrawdown = idx.length >= 2 ? drawdown(idx) : null;
    const vol = e.volumeDivine;

    const liquidity = vol == null || vol <= 0 ? 0 : clamp(Math.log10(vol / R.thinVolumeDiv) / Math.log10(R.deepVolumeDiv / R.thinVolumeDiv));
    const t7 = e.change7d ?? 0;
    const steadiness = upDays == null ? 0.5 : t7 >= 0 ? upDays : 1 - upDays;
    const trend = clamp(0.5 + (Math.tanh(t7 / 60) / 2) * (0.5 + steadiness / 2));
    const stability = volatility == null ? 0.3 : clamp(1 - volatility / R.wildDailyPct) * clamp(1 - (maxDrawdown ?? 0) / 80, 0.2, 1);
    const value = clamp(Math.log10(Math.max(e.exalted, 1e-4) / 0.01) / Math.log10(1000 / 0.01)); // 0.01 ex -> 0, 1000 ex -> 1

    let score = 100 * (0.35 * liquidity + 0.25 * trend + 0.25 * stability + 0.15 * value);
    const flags: string[] = [];
    if (vol == null || vol < R.thinVolumeDiv) { flags.push("Thin market"); score = Math.min(score, 35); }
    if (volatility != null && volatility > R.wildDailyPct) { flags.push("Wild swings"); score = Math.min(score, 40); }
    else if (volatility != null && volatility > R.volatileDailyPct) { flags.push("Volatile"); score *= 0.85; }
    if (t7 <= R.crash7dPct) { flags.push("Crashing"); score = Math.min(score, 30); }
    if (e.change24h != null && Math.abs(e.change24h) >= R.spike24hPct) { flags.push(e.change24h > 0 ? "Spiked today" : "Dumped today"); score *= 0.85; }
    if (t7 >= R.runUp7dPct) { flags.push("Big run-up (may fall back)"); score *= 0.85; }
    if (e.adjusted) { flags.push("Shard capped"); score *= 0.8; }
    if (e.confidence === "low") { flags.push("Low confidence"); score = Math.min(score, 35); }

    let verdict: Verdict;
    let why: string;
    const liquid = vol != null && vol >= R.liquidVolumeDiv;
    const calm = volatility != null && volatility <= R.volatileDailyPct;
    if (flags.includes("Thin market") || flags.includes("Crashing") || flags.includes("Wild swings") || flags.includes("Low confidence")) {
      verdict = "avoid";
      why = "Too risky to value or sell reliably right now.";
    } else if (liquid && calm && t7 >= -10 && t7 <= R.keepMax7dPct && e.exalted >= 1) {
      verdict = "keep";
      why = "Liquid, steady price: a safe place to hold value.";
    } else if (liquid && e.exalted >= R.minTradeEx && volatility != null && volatility >= 5) {
      verdict = "trade";
      why = t7 >= R.runUp7dPct ? "Hot item with volume: tradeable, but sell into the rise rather than hold." : "Enough volume and price movement to buy low and sell high.";
    } else {
      verdict = "watch";
      why = t7 > 20 ? "Rising, but volume or stability is not there yet." : "Nothing stands out yet; check again later.";
    }

    out.push({
      key: e.key, name: e.name, image: e.image, type: e.type, exalted: e.exalted, volumeDivine: vol,
      change24h: e.change24h, change7d: e.change7d, volatility,
      unitsTraded: vol != null && e.divine != null && e.divine > 0 ? vol / e.divine : null,
      ease: easeOfSelling(vol), easeScore: Math.round(liquidity * 100), upDays, maxDrawdown,
      score: Math.round(score * 10) / 10, parts: { liquidity, trend, stability, value }, verdict, flags, why,
    });
  }
  return out.sort((a, b) => b.score - a.score);
}
