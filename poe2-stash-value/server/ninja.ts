import fs from "node:fs";
import path from "node:path";
import type { OverviewResponse } from "../shared/types";

/** poe.ninja refreshes PoE2 data roughly hourly and HTTP-caches ~5 min. */
const MIN_REFRESH_MS = 5 * 60 * 1000;
const LEAGUES_TTL_MS = 60 * 60 * 1000;
const UA = "poe2-stash-value/0.1 (local personal stash calculator)";

interface Cached {
  value: OverviewResponse;
  etag: string | null;
  at: number;
}

/** Small client with in-memory + on-disk cache and ETag revalidation. */
export class NinjaClient {
  private cache = new Map<string, Cached>();
  private leaguesCache: { at: number; value: { id: string; name: string }[] } | null = null;
  private icons = new Map<string, { body: Buffer; type: string }>();
  private inflight = new Map<string, Promise<OverviewResponse>>();
  private file: string;

  constructor(public base: string, cacheDir = path.resolve(".cache")) {
    this.file = path.join(cacheDir, "overviews.json");
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8")) as [string, Cached][];
      this.cache = new Map(saved);
    } catch {
      /* no saved cache yet */
    }
  }

  cacheSize() {
    return this.cache.size;
  }

  private persist() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify([...this.cache]));
    } catch {
      /* cache is best effort */
    }
  }

  async leagues(): Promise<{ id: string; name: string }[]> {
    if (this.leaguesCache && Date.now() - this.leaguesCache.at < LEAGUES_TTL_MS) return this.leaguesCache.value;
    const r = await fetch(`${this.base}/poe2/api/economy/leagues`, { headers: { "User-Agent": UA } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const value = (await r.json()) as { id: string; name: string }[];
    this.leaguesCache = { at: Date.now(), value };
    return value;
  }

  overview(league: string, type: string): Promise<OverviewResponse> {
    const key = `${league}|${type}`;
    const hit = this.cache.get(key);
    // Never hit poe.ninja more often than every 5 minutes, even when forced.
    if (hit && Date.now() - hit.at < (hit.value.stale ? 60_000 : MIN_REFRESH_MS)) return Promise.resolve(hit.value);
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.fetchOverview(league, type, hit).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async fetchOverview(league: string, type: string, hit: Cached | undefined): Promise<OverviewResponse> {
    const url = `${this.base}/poe2/api/economy/exchange/current/overview?league=${encodeURIComponent(league)}&type=${encodeURIComponent(type)}`;
    const key = `${league}|${type}`;
    try {
      const headers: Record<string, string> = { "User-Agent": UA, Accept: "application/json" };
      if (hit?.etag) headers["If-None-Match"] = hit.etag;
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
      if (r.status === 304 && hit) {
        const value = { ...hit.value, fetchedAt: new Date().toISOString(), stale: false, error: undefined };
        this.cache.set(key, { ...hit, value, at: Date.now() });
        this.persist();
        return value;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      if (!data?.core?.rates || !Array.isArray(data?.lines) || !Array.isArray(data?.items)) {
        throw new Error("unexpected response shape (the poe.ninja API may have changed)");
      }
      const lm = r.headers.get("last-modified");
      const value: OverviewResponse = {
        league, type, data,
        fetchedAt: new Date().toISOString(),
        sourceUpdatedAt: lm ? new Date(lm).toISOString() : null,
        stale: false,
      };
      this.cache.set(key, { value, etag: r.headers.get("etag"), at: Date.now() });
      this.persist();
      return value;
    } catch (e) {
      if (hit) {
        // Serve the last good copy, clearly marked as stale.
        const value = { ...hit.value, stale: true, error: (e as Error).message };
        this.cache.set(key, { ...hit, value, at: Date.now() }); // retry in 1 min, not on every request
        return value;
      }
      throw e;
    }
  }

  async icon(url: string): Promise<{ body: Buffer; type: string }> {
    const hit = this.icons.get(url);
    if (hit) return hit;
    const r = await fetch(url, { headers: { "User-Agent": UA } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const v = { body: Buffer.from(await r.arrayBuffer()), type: r.headers.get("content-type") ?? "image/webp" };
    this.icons.set(url, v);
    return v;
  }
}
