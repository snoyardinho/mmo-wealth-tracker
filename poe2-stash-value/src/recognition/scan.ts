// Turns a screenshot + slot boxes into inventory rows. Kept apart from pricing:
// it only needs the list of known items (keys, names, icons).
import type { InventoryRow, PriceEntry } from "../../shared/types";
import { loadReferenceIcons, matchSlot, slotVector } from "./iconMatch";
import { OCR_MIN_CONFIDENCE, readStack } from "./stackOcr";

export interface Box { x: number; y: number; w: number; h: number }

export const GRID_PRESETS: { label: string; cols: number; rows: number }[] = [
  { label: "Stash tab (12 x 12)", cols: 12, rows: 12 },
  { label: "Quad stash tab (24 x 24)", cols: 24, rows: 24 },
  { label: "Character inventory (12 x 5)", cols: 12, rows: 5 },
];

export function gridBoxes(area: Box, cols: number, rows: number): Box[] {
  const w = area.w / cols, h = area.h / rows;
  const out: Box[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push({ x: area.x + c * w, y: area.y + r * h, w, h });
  return out;
}

let seq = 0;
export const newRowId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;

export async function scanScreenshot(
  img: ImageBitmap,
  boxes: Box[],
  items: PriceEntry[],
  screenshotId: string,
  onProgress: (msg: string) => void,
): Promise<InventoryRow[]> {
  onProgress("Loading item icons…");
  const refs = await loadReferenceIcons(items, (d, t) => onProgress(`Loading item icons ${d}/${t}…`));
  const names = new Map(items.map((i) => [i.key, i.name]));
  const rows: InventoryRow[] = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    onProgress(`Reading slot ${i + 1} of ${boxes.length}…`);
    const { vec, empty } = slotVector(img, b.x, b.y, b.w, b.h);
    const m = matchSlot(vec, empty, refs);
    if (m.empty) continue;
    console.debug(`slot ${i}: best=${m.key} d=${m.distance.toFixed(3)} margin=${m.margin.toFixed(3)}`);
    const stack = await readStack(img, b.x, b.y, b.w, b.h);
    const notes: string[] = [];
    if (m.reason) notes.push(m.reason);
    if (stack.quantity == null) notes.push("Stack size not readable; please type it.");
    else if (stack.confidence < OCR_MIN_CONFIDENCE) notes.push(`Stack size read as ${stack.quantity} but unsure (${Math.round(stack.confidence)}%).`);
    const sure = m.key != null && !m.reason && stack.quantity != null && stack.confidence >= OCR_MIN_CONFIDENCE;
    rows.push({
      rowId: newRowId(),
      itemKey: m.key,
      label: m.key ? names.get(m.key) ?? m.key : "Unknown item",
      quantity: stack.quantity,
      status: sure ? "confirmed" : "needs_check",
      screenshotId,
      note: notes.join(" ") || undefined,
      candidates: m.candidates.length ? m.candidates : undefined,
    });
  }
  onProgress(`Done: ${rows.length} stacks found.`);
  return rows;
}
