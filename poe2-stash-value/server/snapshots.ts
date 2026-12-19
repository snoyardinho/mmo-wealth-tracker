// Saves market + stash snapshots to disk (data/snapshots) and takes them
// automatically every 1 or 2 days while the app is running.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildPriceTable } from "../shared/pricing";
import { makeSnapshot, summarize, type Snapshot, type SnapshotSummary } from "../shared/snapshots";
import type { InventoryRow, OverviewResponse } from "../shared/types";
import type { NinjaClient } from "./ninja";
import { WATCHLIST, WATCHLIST_TYPES } from "../shared/watchlist";

export interface SnapshotConfig {
  league: string | null;
  types: string[];
  everyDays: 0 | 1 | 2; // 0 = automatic snapshots off
  rows: InventoryRow[];
}

const CHECK_EVERY_MS = 30 * 60 * 1000;

export class SnapshotStore {
  private dir: string;
  private cfgFile: string;
  config: SnapshotConfig = { league: null, types: ["Currency"], everyDays: 1, rows: [] };
  lastAutoError: string | null = null;

  constructor(private ninja: NinjaClient, dataDir = path.resolve("data")) {
    this.dir = path.join(dataDir, "snapshots");
    this.cfgFile = path.join(dataDir, "snapshot-config.json");
    fs.mkdirSync(this.dir, { recursive: true });
    // Copy bundled starting snapshots (e.g. the watchlist's first day) in once; never overwrite.
    const seed = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "seed", "snapshots");
    try {
      for (const f of fs.readdirSync(seed)) {
        const dest = path.join(this.dir, f);
        if (f.endsWith(".json") && !fs.existsSync(dest)) fs.copyFileSync(path.join(seed, f), dest);
      }
    } catch { /* no seed folder */ }
    try {
      this.config = { ...this.config, ...JSON.parse(fs.readFileSync(this.cfgFile, "utf8")) };
    } catch { /* first run */ }
  }

  setConfig(c: Partial<SnapshotConfig>) {
    this.config = { ...this.config, ...c };
    fs.writeFileSync(this.cfgFile, JSON.stringify(this.config));
  }

  list(league?: string): SnapshotSummary[] {
    const out: SnapshotSummary[] = [];
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const s = JSON.parse(fs.readFileSync(path.join(this.dir, f), "utf8")) as Snapshot;
        if (!league || s.league === league) out.push(summarize(s));
      } catch { /* skip damaged file */ }
    }
    return out.sort((a, b) => a.takenAt.localeCompare(b.takenAt));
  }

  get(id: string): Snapshot | null {
    if (!/^[\w-]+$/.test(id)) return null;
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, `${id}.json`), "utf8")); } catch { return null; }
  }

  remove(id: string): boolean {
    if (!/^[\w-]+$/.test(id)) return false;
    try { fs.unlinkSync(path.join(this.dir, `${id}.json`)); return true; } catch { return false; }
  }

  async take(opts: { league: string | null; types: string[]; rows: InventoryRow[]; auto: boolean }): Promise<Snapshot> {
    const league = opts.league ?? (await this.ninja.leagues())[0]?.id;
    if (!league) throw new Error("No league available from poe.ninja");
    const types = [...new Set(["Currency", ...WATCHLIST_TYPES, ...opts.types.filter((t) => /^[A-Za-z]+$/.test(t))])];
    const overviews: OverviewResponse[] = [];
    for (const t of types) {
      try { overviews.push(await this.ninja.overview(league, t)); } catch (e) { if (t === "Currency") throw e; }
    }
    if (overviews.some((o) => o.stale)) throw new Error("poe.ninja is not answering; not saving a snapshot of old prices");
    const snap = makeSnapshot(buildPriceTable(overviews), opts.rows, opts.auto);
    fs.writeFileSync(path.join(this.dir, `${snap.id}.json`), JSON.stringify(snap));
    return snap;
  }

  /** Price and volume of every watchlist item in every snapshot of a league, oldest first. */
  watchHistory(league: string) {
    const keys = new Set(WATCHLIST.map((w) => w.key));
    const series: Record<string, { takenAt: string; exalted: number; divine: number; volumeDivine: number | null }[]> = {};
    for (const sum of this.list(league)) {
      const s = this.get(sum.id);
      if (!s) continue;
      for (const it of s.items) {
        if (!keys.has(it.key)) continue;
        (series[it.key] ??= []).push({ takenAt: s.takenAt, exalted: it.exalted, divine: it.exalted / s.exaltedPerDivine, volumeDivine: it.volumeDivine });
      }
    }
    return series;
  }

  /** Take an automatic snapshot if the newest one for this league is old enough. */
  async tick(now = Date.now()) {
    const c = this.config;
    if (!c.everyDays) return;
    try {
      const league = c.league ?? (await this.ninja.leagues())[0]?.id;
      const last = this.list(league).at(-1);
      const due = !last || now - new Date(last.takenAt).getTime() >= c.everyDays * 86400000 - 60 * 60 * 1000;
      if (!due) return;
      await this.take({ league, types: c.types, rows: c.rows, auto: true });
      this.lastAutoError = null;
    } catch (e) {
      this.lastAutoError = (e as Error).message;
    }
  }

  start() {
    setTimeout(() => this.tick(), 15000);
    setInterval(() => this.tick(), CHECK_EVERY_MS);
  }
}
