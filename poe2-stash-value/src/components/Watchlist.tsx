// Watchlist: 30 items picked on 2026-12-19 from how they moved last league.
// Every snapshot stores their price, so this tab shows how each one is doing since then.
import { useCallback, useEffect, useState } from "react";
import { WATCHLIST, WATCHLIST_STARTED, type WatchItem } from "../../shared/watchlist";
import type { InventoryRow } from "../../shared/types";
import { num, pct } from "../format";
import type { Settings } from "../settings";

type Point = { takenAt: string; exalted: number; divine: number; volumeDivine: number | null };

function Spark({ pts }: { pts: Point[] }) {
  if (pts.length < 2) return <span className="muted sm">needs 2+ snapshots</span>;
  const W = 120, H = 28, v = pts.map((p) => p.divine), lo = Math.min(...v), hi = Math.max(...v), sp = hi - lo || 1;
  const xy = v.map((y, i) => `${(i / (v.length - 1)) * W},${H - 2 - ((y - lo) / sp) * (H - 4)}`).join(" ");
  const up = v[v.length - 1] >= v[0];
  return <svg width={W} height={H} role="img" aria-label="price trend"><polyline fill="none" stroke={up ? "#5fbf7f" : "#d86060"} strokeWidth="1.5" points={xy} /></svg>;
}

function Group({ title, note, items, series }: { title: string; note: string; items: WatchItem[]; series: Record<string, Point[]> }) {
  return (
    <section>
      <h3>{title}</h3>
      <p className="muted sm">{note}</p>
      <table className="table">
        <thead><tr>
          <th>Item</th><th className="r">Last league d30 / d60 / d90</th><th className="r">Peak day</th>
          <th className="r">Start (ex)</th><th className="r">Now (ex)</th><th className="r">Change in Divine</th><th className="r">Volume now (div)</th><th>Trend</th>
        </tr></thead>
        <tbody>
          {items.map((w) => {
            const s = series[w.key] ?? [];
            const first = s[0], last = s[s.length - 1];
            const ch = first && last ? (last.divine / first.divine - 1) * 100 : null;
            return (
              <tr key={w.group + w.key}>
                <td>{w.name}</td>
                <td className="r">{w.x30}x / {w.x60}x / {w.x90}x</td>
                <td className="r">{w.peakDay}</td>
                <td className="r">{first ? num(first.exalted) : "–"}</td>
                <td className="r">{last ? num(last.exalted) : "–"}</td>
                <td className={`r ${ch == null ? "" : ch >= 0 ? "pos" : "neg"}`}>{ch == null || s.length < 2 ? "–" : pct(ch)}</td>
                <td className="r">{last?.volumeDivine != null ? num(last.volumeDivine) : "–"}</td>
                <td><Spark pts={s} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

export function Watchlist({ league, settings, rows }: { league: string | null; settings: Settings; rows: InventoryRow[] }) {
  const [series, setSeries] = useState<Record<string, Point[]>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await fetch(`/api/watchlist${league ? `?league=${encodeURIComponent(league)}` : ""}`).then((x) => x.json());
    if (r.error) setErr(r.error); else setSeries(r.series);
  }, [league]);
  useEffect(() => { load(); }, [load]);
  const snapNow = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await fetch("/api/snapshots", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ league: settings.league, types: settings.types, rows }) });
      if (!r.ok) throw new Error((await r.json()).error ?? "snapshot failed");
      await load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const n = Math.max(0, ...Object.values(series).map((s) => s.length));
  return (
    <>
      <p className="note">
        Started {WATCHLIST_STARTED}. Items picked because they rose in Divine during last league (Runes of Aldur) and trade a lot now.
        "Change" compares the first snapshot with the newest one, in Divine. Every snapshot (automatic or manual) records these items, so this fills in over time.
        Based on one past league only; a patch can change any item.
      </p>
      <div className="filters">
        <button onClick={snapNow} disabled={busy}>{busy ? "Taking snapshot…" : "Take snapshot now"}</button>
        <span className="muted sm">{n} snapshot{n === 1 ? "" : "s"} so far</span>
      </div>
      {err && <p className="warn">{err}</p>}
      <Group title="High value (stack a few)" note="Endgame items that grew most last league." items={WATCHLIST.filter((w) => w.group === "high")} series={series} />
      <Group title="Low value, 5 to 100 Exalted each (stack many)" note="Cheap, busy items. The first ~8 rose clearly last league; the last few were roughly flat, kept as a baseline." items={WATCHLIST.filter((w) => w.group === "low")} series={series} />
    </>
  );
}
