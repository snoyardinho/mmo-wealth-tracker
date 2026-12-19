import type { PriceTable } from "../../shared/types";
import type { Valuation } from "../../shared/valuation";
import { num, when } from "../format";
import { ValueTable } from "./ValueTable";

export function Dashboard({ v, prices, unit }: { v: Valuation | null; prices: PriceTable | null; unit: "exalted" | "divine" }) {
  return (
    <section>
      <div className="cards">
        <div className="card big"><div className="k">Total value</div><div className="v">{num(v?.totalExalted)} <small>Exalted</small></div>
          <div className="sub">Counted at poe.ninja market prices</div></div>
        <div className="card big"><div className="k">Total value</div><div className="v">{num(v?.totalDivine)} <small>Divine</small></div>
          <div className="sub">1 Divine = {num(prices?.exaltedPerDivine)} Exalted</div></div>
        <div className="card"><div className="k">Reliable part only</div><div className="v">{num(v?.reliableExalted)} <small>ex</small></div>
          <div className="sub">{num(v?.reliableDivine)} div, leaves out low-confidence prices</div></div>
        <div className="card"><div className="k">Items</div><div className="v">{v?.distinctItems ?? 0} <small>kinds</small></div>
          <div className="sub">{(v?.itemCount ?? 0).toLocaleString()} items in total</div></div>
        <div className="card"><div className="k">Last price update</div><div className="v sm">{prices ? when(prices.sourceUpdatedAt ?? prices.fetchedAt) : "—"}</div>
          <div className="sub">{prices?.league ?? ""}{prices?.stale ? " · poe.ninja unreachable, cached prices" : ""}</div></div>
      </div>
      <p className="note">
        These are <b>estimates</b> at current market rates, not guaranteed sale prices. poe.ninja publishes one market rate per
        currency for PoE2 (no separate buy and sell prices), and selling a large amount at once usually gets less.
        {v && v.pendingRows > 0 && <> <b>{v.pendingRows} stack(s) are waiting for your check in Inventory and are not counted.</b></>}
        {v && v.unpricedItems > 0 && <> {v.unpricedItems} item kind(s) have no price and count as 0.</>}
      </p>
      {v && <ValueTable v={v} unit={unit} />}
    </section>
  );
}
