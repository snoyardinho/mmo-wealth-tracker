import zlib from 'node:zlib';
import fs from 'node:fs';
/** Small PNG reader for 8-bit RGB/RGBA files, only used by tests. */
export function readPng(file) {
  const b = fs.readFileSync(file); let p = 8, w, h, type; const idat = [];
  while (p < b.length) { const n = b.readUInt32BE(p), t = b.toString('latin1', p + 4, p + 8), d = b.subarray(p + 8, p + 8 + n); if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); type = d[9]; if (d[8] !== 8 || d[12] || ![2, 6].includes(type)) throw new Error('PNG kind not supported'); } else if (t === 'IDAT') idat.push(d); p += n + 12; }
  const raw = zlib.inflateSync(Buffer.concat(idat)), bpp = type === 6 ? 4 : 3, stride = w * bpp, cur = Buffer.alloc(stride * h), out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x, a = x >= bpp ? cur[i - bpp] : 0, u = y ? cur[i - stride] : 0, c = x >= bpp && y ? cur[i - stride - bpp] : 0;
      let add = 0; if (f === 1) add = a; else if (f === 2) add = u; else if (f === 3) add = (a + u) >> 1; else if (f === 4) { const q = a + u - c, pa = Math.abs(q - a), pb = Math.abs(q - u), pc = Math.abs(q - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? u : c; }
      cur[i] = raw[y * (stride + 1) + 1 + x] + add;
    }
  }
  for (let i = 0; i < w * h; i++) { out[i * 4] = cur[i * bpp]; out[i * 4 + 1] = cur[i * bpp + 1]; out[i * 4 + 2] = cur[i * bpp + 2]; out[i * 4 + 3] = 255; }
  return { width: w, height: h, data: out };
}
