import { useMemo, useState } from "react";
import type { InventoryRow, PriceTable } from "../../shared/types";
import { findDuplicateScreenshots, isValidQuantity, type Valuation } from "../../shared/valuation";
import { newRowId } from "../recognition/scan";
import { ScreenshotCard, type Shot } from "./ScreenshotCard";
import { ValueTable } from "./ValueTable";

interface Props {
  prices: PriceTable | null;
  rows: InventoryRow[];
  setRows: (f: (r: InventoryRow[]) => InventoryRow[]) => void;
  shots: Shot[];
  setShots: (f: (s: Shot[]) => Shot[]) => void;
  v: Valuation | null;
  unit: "exalted" | "divine";
}

async function hashFile(f: File): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", await f.arrayBuffer());
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function Inventory({ prices, rows, setRows, shots, setShots, v, unit }: Props) {
  const [msg, setMsg] = useState<string | null>(null);
  const items = useMemo(() => (prices ? [...prices.entries.values()].sort((a, b) => a.name.localeCompare(b.name)) : []), [prices]);
  const byName = useMemo(() => new Map(items.map((i) => [i.name.toLowerCase(), i.key])), [items]);
  const nameOf = (k: string | null) => (k && prices?.entries.get(k)?.name) || "";

  const addFiles = async (files: FileList | null) => {
    if (!files) return;
    const skipped: string[] = [];
    for (const f of Array.from(files)) {
      if (!f.type.startsWith("image/")) { skipped.push(`${f.name} (not an image)`); continue; }
      const id = await hashFile(f);
      if (shots.some((s) => s.id === id)) { skipped.push(`${f.name} (already added)`); continue; }
      const bitmap = await createImageBitmap(f);
      setShots((s) => (s.some((x) => x.id === id) ? s : [...s, { id, name: f.name, url: URL.createObjectURL(f), bitmap }]));
    }
    setMsg(skipped.length ? `Skipped: ${skipped.join(", ")}` : null);
  };

  const update = (id: string, p: Partial<InventoryRow>) => setRows((rs) => rs.map((r) => (r.rowId === id ? { ...r, ...p } : r)));
  const dups = findDuplicateScreenshots(rows);
  const shotName = (id: string) => shots.find((s) => s.id === id)?.name ?? "an earlier screenshot";
  const pending = rows.filter((r) => r.status === "needs_check");

  return (
    <section>
      <div className="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); addFiles(e.dataTransfer.files); }}>
        <p><b>Drop stash screenshots here</b> or <label className="filebtn">choose files<input type="file" accept="image/*" multiple hidden onChange={(e) => addFiles(e.target.files)} /></label></p>
        <p className="muted sm">Full-size screenshots work best. Then mark the slots on each one and press Scan. Unsure readings are never counted until you check them.</p>
      </div>
      {msg && <p className="warn">{msg}</p>}
      {!prices && <p className="muted">Waiting for prices; the scanner needs the item list from poe.ninja.</p>}
      {shots.map((s) => (
        <ScreenshotCard key={s.id} shot={s} items={items}
          scanned={rows.filter((r) => r.screenshotId === s.id).length}
          onRows={(newRows) => setRows((rs) => [...rs.filter((r) => r.screenshotId !== s.id), ...newRows])}
          onRemove={() => { setShots((ss) => ss.filter((x) => x.id !== s.id)); setRows((rs) => rs.filter((r) => r.screenshotId !== s.id)); }} />
      ))}

      {dups.map(([a, b]) => (
        <p key={a + b} className="warn">
          "{shotName(b)}" has exactly the same stacks as "{shotName(a)}". If it is the same tab twice, remove one so nothing is counted twice.
        </p>
      ))}

      <h3>Recognised stacks {pending.length > 0 && <span className="pill">{pending.length} to check</span>}</h3>
      <datalist id="item-names">{items.map((i) => <option key={i.key} value={i.name} />)}</datalist>
      <table className="table edit">
        <thead><tr><th>Item</th><th className="r">Quantity</th><th>Status</th><th>From</th><th></th></tr></thead>
        <tbody>
          {rows.map((r) => {
            const qOk = isValidQuantity(r.quantity);
            return (
              <tr key={r.rowId} className={r.status === "needs_check" ? "check" : ""}>
                <td>
                  <input list="item-names" defaultValue={nameOf(r.itemKey) || r.label} key={r.itemKey ?? "none"}
                    className={r.itemKey ? "" : "bad"}
                    onBlur={(e) => {
                      const k = byName.get(e.target.value.trim().toLowerCase()) ?? null;
                      update(r.rowId, { itemKey: k, label: e.target.value, status: "needs_check" });
                    }} />
                  {r.candidates && r.candidates.length > 1 && (
                    <div className="cands">Could be: {r.candidates.map((c) => (
                      <button key={c} className={`chip ${c === r.itemKey ? "on" : ""}`} onClick={() => update(r.rowId, { itemKey: c, label: nameOf(c) })}>{nameOf(c)}</button>
                    ))}</div>
                  )}
                  {r.note && <div className="muted sm">{r.note}</div>}
                </td>
                <td className="r">
                  <input type="number" min={0} step={1} className={`qty ${qOk ? "" : "bad"}`} value={r.quantity ?? ""}
                    onChange={(e) => update(r.rowId, { quantity: e.target.value === "" ? null : Number(e.target.value), status: "needs_check" })} />
                </td>
                <td>
                  {r.status === "confirmed" ? <span className="ok">Counted</span> : (
                    <button className="primary sm" disabled={!r.itemKey || !qOk} title={!r.itemKey ? "Pick an item first" : !qOk ? "Enter a whole number" : ""}
                      onClick={() => update(r.rowId, { status: "confirmed", note: undefined, candidates: undefined })}>Confirm</button>
                  )}
                </td>
                <td className="muted sm">{r.screenshotId ? shotName(r.screenshotId) : "added by hand"}</td>
                <td><button className="link" onClick={() => setRows((rs) => rs.filter((x) => x.rowId !== r.rowId))}>Delete</button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="row-actions">
        <button onClick={() => setRows((rs) => [...rs, { rowId: newRowId(), itemKey: null, label: "", quantity: null, status: "needs_check", screenshotId: null }])}>+ Add item by hand</button>
        {pending.length > 0 && (
          <button onClick={() => setRows((rs) => rs.map((r) => (r.status === "needs_check" && r.itemKey && isValidQuantity(r.quantity) ? { ...r, status: "confirmed", note: undefined, candidates: undefined } : r)))}>
            Confirm all complete rows I have checked
          </button>
        )}
        {rows.length > 0 && <button className="link" onClick={() => confirm("Clear all stacks?") && setRows(() => [])}>Clear all</button>}
      </div>

      <h3>Value</h3>
      {v && <ValueTable v={v} unit={unit} />}
    </section>
  );
}
