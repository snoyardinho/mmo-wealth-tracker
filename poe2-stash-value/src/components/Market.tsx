import { useMemo, useState } from "react";
import type { InventoryRow, PriceTable } from "../../shared/types";
import { num, pct, when } from "../format";
import { Badge } from "./Badge";
import { Ranking } from "./Ranking";

export function Market({ prices, rows }: { prices: PriceTable | null; rows: InventoryRow[] }) {
  const [view, setView] = useState<"prices" | "ranking">("prices");
  if (!prices) return <p className="muted">Loading prices…</p>;
  return (
    <>
      <div className="subtabs">
        <button className={view === "prices" ? "on" : ""} onClick={() => setView("prices")}>Prices</button>
        <button className={view === "ranking" ? "on" : ""} onClick={() => setView("ranking")}>Ranking</button>
      </div>
      {view === "prices" ? <PriceList prices={prices} /> : <Ranking prices={prices} rows={rows} />}
    </>
  );
}

function PriceList({ prices }: { prices: PriceTable }) {
  const [q, setQ] = useState("");
  const list = useMemo(() => {
    return [...prices.entries.values()]
      .filter((e) => e.name.toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => (b.exalted ?? -1) - (a.exalted ?? -1));
  }, [prices, q]);
  return (
    <section>
      <p className="note">
        League <b>{prices.league}</b> · 1 Divine Orb = <b>{num(prices.exaltedPerDivine)}</b> Exalted Orbs · updated {when(prices.sourceUpdatedAt ?? prices.fetchedAt)}.
        Volume is poe.ninja's recent traded value in Divine. poe.ninja does not publish listing counts or separate buy/sell rates for PoE2
        currency, so confidence is based on volume, data freshness and volatility. 24h change is approximate (from daily points).
      </p>
      {prices.warnings.map((w, i) => <p key={i} className="warn">{w}</p>)}
      <input className="search" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
      <table className="table">
        <thead><tr><th>Item</th><th className="r">Exalted</th><th className="r">Divine</th><th className="r">24h</th><th className="r">7d</th><th className="r">Volume (div)</th><th>Confidence</th><th>Why</th></tr></thead>
        <tbody>
          {list.map((e) => (
            <tr key={e.key} className={e.confidence === "none" ? "dim" : ""}>
              <td>{e.image && <img className="ico" src={e.image} alt="" />}{e.name} <span className="muted">{e.type !== "Currency" ? e.type : ""}</span></td>
              <td className="r">{num(e.exalted)}{e.adjusted && e.marketExalted != null && <div className="muted sm">market {num(e.marketExalted)}</div>}</td>
              <td className="r">{num(e.divine)}</td>
              <td className={`r ${(e.change24h ?? 0) < 0 ? "neg" : "pos"}`}>{pct(e.change24h)}</td>
              <td className={`r ${(e.change7d ?? 0) < 0 ? "neg" : "pos"}`}>{pct(e.change7d)}</td>
              <td className="r">{num(e.volumeDivine)}</td>
              <td><Badge c={e.confidence} reasons={e.reasons} /></td>
              <td className="muted sm">{e.reasons.join(" ")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
