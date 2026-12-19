// Reads the stack number printed in the top-left corner of a slot.
// Returns null quantity when the digits are not clearly readable.
import { createWorker, PSM, type Worker } from "tesseract.js";

export const OCR_MIN_CONFIDENCE = 75;

let worker: Promise<Worker> | null = null;
function getWorker(): Promise<Worker> {
  if (!worker) {
    worker = (async () => {
      const w = await createWorker("eng", 1, { workerPath: "/ocr/worker.min.js", corePath: "/ocr/core", langPath: "/ocr/lang" });
      await w.setParameters({ tessedit_char_whitelist: "0123456789", tessedit_pageseg_mode: PSM.SINGLE_WORD });
      return w;
    })();
  }
  return worker;
}

export interface StackRead {
  quantity: number | null;
  confidence: number;
  raw: string;
}

/** Upscale the corner and turn light digits into black-on-white text. */
function cornerCanvas(src: CanvasImageSource, x: number, y: number, w: number, h: number, threshold: number): HTMLCanvasElement {
  const cw = w * 0.6, ch = h * 0.36, scale = 4, pad = 24;
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(cw * scale)) + pad * 2;
  c.height = Math.max(1, Math.round(ch * scale)) + pad * 2;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(src, x, y, cw, ch, pad, pad, c.width - pad * 2, c.height - pad * 2);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  for (let p = 0; p < d.length; p += 4) {
    // Stack numbers are white-ish text; everything else becomes background.
    const mn = Math.min(d[p], d[p + 1], d[p + 2]);
    const v = mn > threshold ? 0 : 255;
    d[p] = d[p + 1] = d[p + 2] = v;
    d[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/**
 * Reads the corner twice with different thresholds. A number only counts as
 * sure when both reads agree; Tesseract's own score is unreliable for 1-4 digits.
 */
export async function readStack(src: CanvasImageSource, x: number, y: number, w: number, h: number): Promise<StackRead> {
  const w0 = await getWorker();
  const reads: string[] = [];
  for (const t of [140, 175]) {
    const { data } = await w0.recognize(cornerCanvas(src, x, y, w, h, t));
    reads.push((data.text ?? "").replace(/\D/g, ""));
  }
  const raw = reads.join(" / ");
  const ok = reads.filter((r) => r.length > 0 && r.length <= 6);
  if (ok.length === 0) return { quantity: null, confidence: 0, raw };
  const agree = ok.length === 2 && ok[0] === ok[1];
  return { quantity: parseInt(ok[0], 10), confidence: agree ? 100 : 50, raw };
}
