import { useCallback, useEffect, useState } from "react";
import { buildPriceTable } from "../shared/pricing";
import type { OverviewResponse, PriceTable } from "../shared/types";
import type { Settings } from "./settings";

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
  return body as T;
}

export const fetchLeagues = () => getJson<{ id: string; name: string }[]>("/api/leagues");

export function usePrices(settings: Settings) {
  const [leagues, setLeagues] = useState<{ id: string; name: string }[]>([]);
  const [prices, setPrices] = useState<PriceTable | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typeErrors, setTypeErrors] = useState<string[]>([]);

  useEffect(() => {
    fetchLeagues().then(setLeagues).catch((e) => setError(e.message));
  }, []);

  const league = settings.league ?? leagues[0]?.id ?? null;
  const typesKey = ["Currency", ...settings.types.filter((t) => t !== "Currency")].join(",");

  const load = useCallback(async () => {
    if (!league) return;
    setLoading(true);
    try {
      const types = typesKey.split(",");
      const results = await Promise.allSettled(
        types.map((t) => getJson<OverviewResponse>(`/api/overview?league=${encodeURIComponent(league)}&type=${t}`)),
      );
      const ok: OverviewResponse[] = [];
      const errs: string[] = [];
      results.forEach((r, i) => (r.status === "fulfilled" ? ok.push(r.value) : errs.push(`${types[i]}: ${r.reason.message}`)));
      if (!ok.some((o) => o.type === "Currency")) throw new Error(errs[0] ?? "Currency prices unavailable");
      setPrices(buildPriceTable(ok));
      setTypeErrors(errs);
      setError(null);
    } catch (e) {
      setError((e as Error).message); // keep the previous prices on screen
    } finally {
      setLoading(false);
    }
  }, [league, typesKey]);

  useEffect(() => {
    load();
    const mins = Math.min(15, Math.max(5, settings.refreshMinutes));
    const t = setInterval(load, mins * 60 * 1000);
    return () => clearInterval(t);
  }, [load, settings.refreshMinutes]);

  return { leagues, league, prices, loading, error, typeErrors, reload: load };
}
