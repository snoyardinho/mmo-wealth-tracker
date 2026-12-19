import { useMemo, useState } from "react";
import { RANK_RULES, rankItems, type RankedItem, type Verdict } from "../../shared/ranking";
import type { PriceTable } from "../../shared/types";
import { num, pct } from "../format";

type SortKey = "score" | "exalted" | "volumeDivine" | "change24h" | "change7d" | "volatility" | "name";
const COLS: { k: SortKey; label: string; title: string }[] = [
  { k: "score", label: "Score", title: "0-100, higher is better" },
  { k: "exalted", label: "Price (ex)", title: "Price of one item in Exalted" },
  { k: "volumeDivine", label: "Volume (div)", title: "Recent traded value in Divine" },
  { k: "change24h", label: "24h", title: "Approximate change over the last day" },
  { k: "change7d", label: "7d", title: "Change over 7 days" },
  { k: "volatility", label: "Swing/day", title: "Typical day-to-day move (standard deviation)" },
];
const VERDICTS: { v: Verdict; label: string }[] = [
  { v: "trade", label: "Trade" }, { v: "keep", label: "Keep" }, { v: "watch", label: "Watch" }, { v: "avoid", label: "Avoid" },
];

export function Ranking({ prices }: { prices: PriceTable }) {
  const all = useMemo(() => rankItems([...prices.entries.values()]), [prices]);
  const [sort, setSort] = useState<{ k: SortKey; desc: boolean }>({ k: "score", desc: true });
  const [show, setShow] = useState<Set<Verdict>>(new Set(["trade", "keep", "watch", "avoid"]));
  const [minVol, setMinVol] = useState(0);
  const [q, setQ] = useState("");

  const list = useMemo(() => {
    const val = (r: RankedItem): number | string | null => (sort.k === "name" ? r.name : r[sort.k]);
    return all
      .filter((r) => show.has(r.verdict) && (r.volumeDivine ?? 0) >= minVol && r.name.toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => {
        const x = val(a), y = val(b);
        if (x == null && y == null) return 0;
        if (x == null) return 1; // missing values always last
        if (y == null) return -1;
        const c = typeof x === "string" ? x.localeCompare(y as string) : (x as number) - (y as number);
        return sort.desc ? -c : c;
      });
  }, [all, sort, show, minVol, q]);

  const counts = Object.fromEntries(VERDICTS.map(({ v }) => [v, all.filter((r) => r.verdict === v).length]));
  const head = (k: SortKey, label: string, title = "", right = true) => (
    <th className={`sortable ${right ? "r" : ""}`} title={title}
      onClick={() => setSort((s) => ({ k, desc: s.k === k ? !s.desc : k !== "name" }))}>
      {label}{sort.k === k ? (sort.desc ? " ▼" : " ▲") : ""}
    </th>
  );

  return (
    <section>
      <p className="note">
        Score = 35% volume + 25% trend (steady rises count more than one spike) + 25% stability (small daily swings and drops) + 15% price per item.
        Flags cut the score: thin market (under {RANK_RULES.thinVolumeDiv} div), daily swings over {RANK_RULES.volatileDailyPct}% (wild over {RANK_RULES.wildDailyPct}%),
        a fall of {-RANK_RULES.crash7dPct}%+ in 7 days, a {RANK_RULES.spike24hPct}%+ move today, a {RANK_RULES.runUp7dPct}%+ run-up in 7 days, a capped shard price or low-confidence data.
        <br /><b>Trade</b>: liquid and moving, room to buy low and sell high. <b>Keep</b>: liquid, steady (7d between -10% and +{RANK_RULES.keepMax7dPct}%) and worth 1+ ex, a safe store of value.
        <b> Watch</b>: something is missing (volume or steadiness). <b>Avoid</b>: too thin, too wild or crashing.
        Based on 7 days of poe.ninja data; this is a guide, not a promise.
      </p>
      <div className="filters">
        {VERDICTS.map(({ v, label }) => (
          <label key={v} className="check">
            <input type="checkbox" checked={show.has(v)} onChange={() => setShow((s) => { const n = new Set(s); n.has(v) ? n.delete(v) : n.add(v); return n; })} />
            <span className={`verdict ${v}`}>{label}</span> {counts[v]}
          </label>
        ))}
        <label>Min volume (div) <input type="number" min={0} value={minVol} onChange={(e) => setMinVol(Number(e.target.value) || 0)} style={{ width: 80 }} /></label>
        <input className="search" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <table className="table">
        <thead><tr>
          <th>#</th>{head("name", "Item", "", false)}<th>Verdict</th>
          {COLS.map((c) => head(c.k, c.label, c.title))}
          <th>Flags / why</th>
        </tr></thead>
        <tbody>
          {list.map((r, i) => (
            <tr key={r.key}>
              <td className="muted">{i + 1}</td>
              <td>{r.image && <img className="ico" src={r.image} alt="" />}{r.name}{r.type !== "Currency" && <span className="muted sm"> {r.type}</span>}</td>
              <td><span className={`verdict ${r.verdict}`}>{VERDICTS.find((v) => v.v === r.verdict)!.label}</span></td>
              <td className="r" title={`volume ${(r.parts.liquidity * 100).toFixed(0)} · trend ${(r.parts.trend * 100).toFixed(0)} · stability ${(r.parts.stability * 100).toFixed(0)} · price ${(r.parts.value * 100).toFixed(0)}`}>
                <div className="scorebar"><span style={{ width: `${r.score}%` }} /></div><b>{r.score.toFixed(0)}</b>
              </td>
              <td className="r">{num(r.exalted)}</td>
              <td className="r">{num(r.volumeDivine)}</td>
              <td className={`r ${(r.change24h ?? 0) < 0 ? "neg" : "pos"}`}>{pct(r.change24h)}</td>
              <td className={`r ${(r.change7d ?? 0) < 0 ? "neg" : "pos"}`}>{pct(r.change7d)}</td>
              <td className="r">{r.volatility == null ? "—" : `${r.volatility.toFixed(0)}%`}</td>
              <td className="sm">{r.flags.map((f) => <span key={f} className="flag">{f}</span>)}<div className="muted">{r.why}</div></td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.length === 0 && <p className="muted">No items match these filters.</p>}
    </section>
  );
}
