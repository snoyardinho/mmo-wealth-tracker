import type { Confidence } from "../../shared/types";
import { CONF_LABEL } from "../format";
export function Badge({ c, reasons }: { c: Confidence; reasons?: string[] }) {
  return <span className={`badge ${c}`} title={reasons?.join("\n") || "Enough volume, recent data."}>{CONF_LABEL[c]}</span>;
}
export function Reasons({ reasons }: { reasons: string[] }) {
  if (!reasons.length) return null;
  return <ul className="reasons">{reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>;
}
