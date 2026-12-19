import type { Valuation } from "../../shared/valuation";
import { num } from "../format";
import { Badge, Reasons } from "./Badge";

export function ValueTable({ v, unit }: { v: Valuation; unit: "exalted" | "divine" }) {
  if (v.rows.length === 0) return <p className="muted">No counted items yet. Upload a screenshot or add items by hand in Inventory.</p>;
  const u = unit === "exalted" ? "ex" : "div";
  const conv = (ex: number | null, div: number | null) => (unit === "exalted" ? ex : div);
  return (
    <table className="table">
      <thead><tr><th>Item</th><th className="r">Quantity</th><th className="r">Price each ({u})</th><th className="r">Total ({u})</th><th className="r">Share</th><th>Price quality</th></tr></thead>
      <tbody>
        {v.rows.map((r) => (
          <tr key={r.itemKey} className={r.confidence === "none" ? "dim" : ""}>
            <td>{r.image && <img className="ico" src={r.image} alt="" />}{r.name}{r.adjusted && <span className="tag">shard capped</span>}</td>
            <td className="r">{r.quantity.toLocaleString()}</td>
            <td className="r">{num(unit === "exalted" ? r.unitExalted : r.unitExalted != null ? r.totalDivine! / r.quantity : null)}</td>
            <td className="r b">{num(conv(r.totalExalted, r.totalDivine))}</td>
            <td className="r">{r.sharePct == null ? "—" : `${r.sharePct.toFixed(1)}%`}</td>
            <td><Badge c={r.confidence} reasons={r.reasons} />{r.confidence !== "high" && <Reasons reasons={r.reasons} />}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
