import { useEffect, useRef, useState } from "react";
import type { InventoryRow, PriceEntry } from "../../shared/types";
import { GRID_PRESETS, gridBoxes, scanScreenshot, type Box } from "../recognition/scan";

export interface Shot {
  id: string; // content hash: the same file is never added twice
  name: string;
  url: string;
  bitmap: ImageBitmap;
}

interface Props {
  shot: Shot;
  items: PriceEntry[];
  scanned: number;
  onRows: (rows: InventoryRow[]) => void;
  onRemove: () => void;
}

/** Shows one screenshot. The user drags a box around the item grid (or clicks single slots), then scans. */
export function ScreenshotCard({ shot, items, scanned, onRows, onRemove }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<"grid" | "click">("grid");
  const [preset, setPreset] = useState(0);
  const [area, setArea] = useState<Box | null>(null);
  const [clicks, setClicks] = useState<Box[]>([]);
  const [slot, setSlot] = useState(Math.round(shot.bitmap.width / 30));
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const g = GRID_PRESETS[preset];
  const boxes = mode === "grid" ? (area ? gridBoxes(area, g.cols, g.rows) : []) : clicks;

  useEffect(() => {
    const c = ref.current!;
    c.width = shot.bitmap.width;
    c.height = shot.bitmap.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(shot.bitmap, 0, 0);
    ctx.lineWidth = Math.max(1, c.width / 800);
    ctx.strokeStyle = "rgba(255,200,60,0.8)";
    for (const b of boxes) ctx.strokeRect(b.x, b.y, b.w, b.h);
    if (mode === "grid" && area) {
      ctx.strokeStyle = "#4fd1c5";
      ctx.lineWidth *= 3;
      ctx.strokeRect(area.x, area.y, area.w, area.h);
    }
  }, [shot, boxes, area, mode]);

  const pos = (e: React.MouseEvent) => {
    const c = ref.current!;
    const r = c.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * c.width, y: ((e.clientY - r.top) / r.height) * c.height };
  };

  const down = (e: React.MouseEvent) => {
    const p = pos(e);
    if (mode === "click") {
      setClicks((cs) => [...cs, { x: p.x - slot / 2, y: p.y - slot / 2, w: slot, h: slot }]);
      return;
    }
    setDrag(p);
    setArea(null);
  };
  const move = (e: React.MouseEvent) => {
    if (!drag || mode !== "grid") return;
    const p = pos(e);
    setArea({ x: Math.min(drag.x, p.x), y: Math.min(drag.y, p.y), w: Math.abs(p.x - drag.x), h: Math.abs(p.y - drag.y) });
  };

  const scan = async () => {
    setErr(null);
    try {
      const rows = await scanScreenshot(shot.bitmap, boxes, items, shot.id, setBusy);
      onRows(rows);
    } catch (e) {
      setErr(`Scan failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="shot">
      <div className="shot-head">
        <b>{shot.name}</b>
        <span className="muted">{scanned ? `${scanned} stacks found` : "not scanned yet"}</span>
        <button className="link" onClick={onRemove}>Remove</button>
      </div>
      <div className="shot-tools">
        <label><input type="radio" checked={mode === "grid"} onChange={() => setMode("grid")} /> Grid tab</label>
        {mode === "grid" && (
          <select value={preset} onChange={(e) => setPreset(Number(e.target.value))}>
            {GRID_PRESETS.map((p, i) => <option key={i} value={i}>{p.label}</option>)}
          </select>
        )}
        <label><input type="radio" checked={mode === "click"} onChange={() => setMode("click")} /> Click each stack (currency tab)</label>
        {mode === "click" && (
          <>
            <label>slot size <input type="range" min={20} max={200} value={slot} onChange={(e) => setSlot(Number(e.target.value))} /></label>
            <button onClick={() => setClicks((c) => c.slice(0, -1))} disabled={!clicks.length}>Undo</button>
          </>
        )}
        <button className="primary" disabled={!boxes.length || !!busy || !items.length} onClick={scan}>
          {busy ? "Scanning…" : scanned ? "Scan again" : "Scan"}
        </button>
      </div>
      <p className="muted sm">
        {mode === "grid"
          ? area ? `${g.cols} × ${g.rows} slots marked. Adjust by dragging again.` : "Drag a box exactly around the item grid (outer edge of the slots)."
          : `${clicks.length} stacks marked. Click the middle of each stack; set the slot size so the yellow square covers one slot.`}
      </p>
      {busy && <p className="progress"><span className="spinner" />{busy}</p>}
      {err && <p className="warn">{err}</p>}
      <canvas ref={ref} className="shot-canvas" onMouseDown={down} onMouseMove={move} onMouseUp={() => setDrag(null)} onMouseLeave={() => setDrag(null)} />
    </div>
  );
}
