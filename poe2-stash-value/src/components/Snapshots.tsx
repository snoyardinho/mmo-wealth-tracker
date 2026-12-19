import { useCallback, useEffect, useMemo, useState } from "react";
import { compareSnapshots, type ItemMove, type Snapshot, type SnapshotSummary } from "../../shared/snapshots";
import type { InventoryRow } from "../../shared/types";
import { num, pct } from "../format";
import type { Settings } from "../settings";

interface Props {
  league: string | null;
  settings: Settings;
  setSettings: (s: Settings) => void;
  rows: InventoryRow[];
  unit: "exalted" | "divine";
}

type SortKey = "changePct" | "after" | "volAfter" | "volChangePct" | "name";

const day = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function ValueChart({ list }: { list: SnapshotSummary[] }) {
  const pts = list.filter((s) => s.stashExalted != null);
  if (pts.length < 2) return <p className="muted sm">The stash value chart appears after two snapshots with a stash.</p>;
  const W = 700, H = 160, P = 30;
  const t0 = new Date(pts[0].takenAt).getTime(), t1 = new Date(pts[pts.length - 1].takenAt).getTime();
  const vals = pts.map((p) => p.stashExalted!);
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const xy = pts.map((p) => [P + ((new Date(p.takenAt).getTime() - t0) / (t1 - t0 || 1)) * (W - 2 * P), H - P - ((p.stashExalted! - lo) / span) * (H - 2 * P)]);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Stash value over time">
      <line x1={P} y1={H - P} x2={W - P} y2={H - P} stroke="#2a2f3a" />
      <polyline fill="none" stroke="#d4a84b" strokeWidth="2" points={xy.map((p) => p.join(",")).join(" ")} />
      {xy.map(([x, y], i) => <circle key={i} cx={x} cy={y} r="3" fill="#d4a84b"><title>{`${day(pts[i].takenAt)}: ${num(pts[i].stashExalted)} ex`}</title></circle>)}
      <text x={P} y={14} fill="#8b93a1" fontSize="11">{num(hi)} ex</text>
      <text x={P} y={H - 8} fill="#8b93a1" fontSize="11">{num(lo)} ex</text>
    </svg>
  );
}

export function Snapshots({ league, settings, setSettings, rows, unit }: Props) {
  const [list, setList] = useState<SnapshotSummary[]>([]);
  const [autoErr, setAutoErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [aId, setAId] = useState<string>("");
  const [bId, setBId] = useState<string>("");
  const [a, setA] = useState<Snapshot | null>(null);
  const [b, setB] = useState<Snapshot | null>(null);
  const [sort, setSort] = useState<{ k: SortKey; desc: boolean }>({ k: "changePct", desc: true });
  const [q, setQ] = useState("");
  const [hideLow, setHideLow] = useState(true);

  const load = useCallback(async () => {
    if (!league) return;
    const r = await fetch(`/api/snapshots?league=${encodeURIComponent(league)}`).then((x) => x.json());
    setList(r.snapshots);
    setAutoErr(r.lastAutoError);
    const n = r.snapshots.length;
    if (n >= 1) setBId((cur) => cur && r.snapshots.some((s: SnapshotSummary) => s.id === cur) ? cur : r.snapshots[n - 1].id);
    if (n >= 2) setAId((cur) => cur && r.snapshots.some((s: SnapshotSummary) => s.id === cur) ? cur : r.snapshots[n - 2].id);
  }, [league]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => { if (aId) fetch(`/api/snapshots/${aId}`).then((r) => r.json()).then(setA); }, [aId]);
  useEffect(() => { if (bId) fetch(`/api/snapshots/${bId}`).then((r) => r.json()).then(setB); }, [bId]);

  const take = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await fetch("/api/snapshots", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ league, types: settings.types, rows }) });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error);
      setAId(bId || ""); setBId(body.id);
      await load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    if (!confirm("Delete this snapshot?")) return;
    await fetch(`/api/snapshots/${id}`, { method: "DELETE" });
    if (id === aId) setAId(""); if (id === bId) setBId("");
    load();
  };

  const cmp = useMemo(() => (a && b && a.id !== b.id ? (new Date(a.takenAt) <= new Date(b.takenAt) ? compareSnapshots(a, b) : compareSnapshots(b, a)) : null), [a, b]);
  const moves = useMemo(() => {
    if (!cmp) return [];
    const val = (m: ItemMove) => (sort.k === "name" ? m.name : m[sort.k]);
    return cmp.moves
      .filter((m) => (!hideLow || !m.lowConfidence) && m.name.toLowerCase().includes(q.toLowerCase()))
      .sort((x, y) => {
        const p = val(x), r = val(y);
        if (p == null && r == null) return 0;
        if (p == null) return 1;
        if (r == null) return -1;
        const c = typeof p === "string" ? p.localeCompare(r as string) : (p as number) - (r as number);
        return sort.desc ? -c : c;
      });
  }, [cmp, sort, q, hideLow]);

  const u = unit === "exalted" ? "ex" : "div";
  const conv = (ex: number | null, rate: number) => (ex == null ? null : unit === "exalted" ? ex : ex / rate);
  const rate = b?.exaltedPerDivine ?? 1;
  const head = (k: SortKey, label: string, right = true) => (
    <th className={`sortable ${right ? "r" : ""}`} onClick={() => setSort((s) => ({ k, desc: s.k === k ? !s.desc : k !== "name" }))}>
      {label}{sort.k === k ? (sort.desc ? " ▼" : " ▲") : ""}
    </th>
  );
  const holds = new Set(b?.stash?.holdings.map((h) => h.key) ?? []);

  return (
    <section>
      <div className="filters">
        <button className="primary" onClick={take} disabled={busy || !league}>{busy ? "Saving…" : "Take snapshot now"}</button>
        <label>Automatic snapshot
          <select value={settings.snapshotEveryDays} onChange={(e) => setSettings({ ...settings, snapshotEveryDays: Number(e.target.value) as 0 | 1 | 2 })}>
            <option value={1}>every day</option><option value={2}>every 2 days</option><option value={0}>off</option>
          </select>
        </label>
        <span className="muted sm">Saved on your PC in the app's <code>data/snapshots</code> folder. Automatic snapshots happen while the app's black window is open.</span>
      </div>
      {err && <p className="warn">{err}</p>}
      {autoErr && <p className="warn">Last automatic snapshot failed: {autoErr}</p>}

      <h3>Stash value over time</h3>
      <ValueChart list={list} />

      <h3>Snapshots ({list.length})</h3>
      {list.length === 0 ? <p className="muted">No snapshots yet for {league}. Press "Take snapshot now" or leave the app running.</p> : (
        <table className="table">
          <thead><tr><th>Taken</th><th>Type</th><th className="r">Stash ({u})</th><th className="r">1 Divine =</th><th className="r">Items priced</th><th></th></tr></thead>
          <tbody>{[...list].reverse().map((s) => (
            <tr key={s.id}>
              <td>{day(s.takenAt)}</td><td className="muted">{s.auto ? "automatic" : "manual"}</td>
              <td className="r">{num(conv(s.stashExalted, s.exaltedPerDivine))}</td><td className="r">{num(s.exaltedPerDivine)} ex</td>
              <td className="r">{s.itemCount}</td>
              <td><button className="link" onClick={() => setAId(s.id)}>Set as "from"</button> <button className="link" onClick={() => setBId(s.id)}>Set as "to"</button> <button className="link" onClick={() => remove(s.id)}>Delete</button></td>
            </tr>))}
          </tbody>
        </table>
      )}

      {list.length >= 2 && (
        <>
          <h3>Compare</h3>
          <div className="filters">
            <label>From <select value={aId} onChange={(e) => setAId(e.target.value)}><option value="">pick…</option>{list.map((s) => <option key={s.id} value={s.id}>{day(s.takenAt)}</option>)}</select></label>
            <label>To <select value={bId} onChange={(e) => setBId(e.target.value)}><option value="">pick…</option>{list.map((s) => <option key={s.id} value={s.id}>{day(s.takenAt)}</option>)}</select></label>
          </div>
        </>
      )}

      {cmp && (
        <>
          <div className="cards">
            <div className="card"><div className="k">Period</div><div className="v">{cmp.days.toFixed(1)} <small>days</small></div></div>
            <div className="card"><div className="k">Stash change</div>
              <div className={`v ${(cmp.stash?.change ?? 0) < 0 ? "neg" : "pos"}`}>{cmp.stash?.change == null ? "—" : `${cmp.stash.change > 0 ? "+" : ""}${num(conv(cmp.stash.change, rate))}`} <small>{u}</small></div>
              <div className="sub">{pct(cmp.stash?.changePct)}{cmp.stash?.fromPrices != null && <> · {num(conv(cmp.stash.fromPrices, rate))} from price moves, {num(conv(cmp.stash.fromQuantities, rate))} from more/fewer items</>}</div></div>
            <div className="card"><div className="k">Divine vs Exalted</div><div className={`v ${cmp.divineMovePct < 0 ? "neg" : "pos"}`}>{pct(cmp.divineMovePct)}</div><div className="sub">change in Exalted per Divine</div></div>
            <div className="card"><div className="k">Market</div><div className="v sm">{cmp.market.up} up · {cmp.market.down} down · {cmp.market.flat} flat</div><div className="sub">median item {pct(cmp.market.medianPct)}</div></div>
          </div>

          <h3>Price moves</h3>
          <div className="filters">
            <input className="search" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
            <label className="check"><input type="checkbox" checked={hideLow} onChange={(e) => setHideLow(e.target.checked)} /> Hide low-confidence prices</label>
          </div>
          <table className="table">
            <thead><tr>{head("name", "Item", false)}<th className="r">Before ({u})</th>{head("after", `Now (${u})`)}{head("changePct", "Price change")}{head("volAfter", "Volume now (div)")}{head("volChangePct", "Volume change")}<th></th></tr></thead>
            <tbody>{moves.map((m) => (
              <tr key={m.key}>
                <td>{m.image && <img className="ico" src={m.image} alt="" />}{m.name}{holds.has(m.key) && <span className="tag">in your stash</span>}</td>
                <td className="r">{num(conv(m.before, a!.exaltedPerDivine))}</td>
                <td className="r">{num(conv(m.after, rate))}</td>
                <td className={`r b ${(m.changePct ?? 0) < 0 ? "neg" : "pos"}`}>{pct(m.changePct)}</td>
                <td className="r">{num(m.volAfter)}</td>
                <td className={`r ${(m.volChangePct ?? 0) < 0 ? "neg" : "pos"}`}>{pct(m.volChangePct)}</td>
                <td className="sm muted">{m.status === "new" ? "new price" : m.status === "gone" ? "no longer priced" : m.lowConfidence ? "low confidence" : ""}</td>
              </tr>))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
