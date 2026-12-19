// Local backend: proxies and caches poe.ninja so the browser never calls it
// directly (poe.ninja asks apps to do this), and serves the built web app.
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NinjaClient } from "./ninja";

const PORT = Number(process.env.PORT ?? 5177);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dev = process.argv.includes("--dev");
const ninja = new NinjaClient(process.env.NINJA_BASE ?? "https://poe.ninja");

const app = express();

app.get("/api/status", (_req, res) => res.json({ ok: true, base: ninja.base, cacheEntries: ninja.cacheSize() }));

app.get("/api/leagues", async (_req, res) => {
  try {
    res.json(await ninja.leagues());
  } catch (e) {
    res.status(502).json({ error: `Could not load leagues from poe.ninja: ${(e as Error).message}` });
  }
});

app.get("/api/overview", async (req, res) => {
  const league = String(req.query.league ?? "");
  const type = String(req.query.type ?? "Currency");
  if (!league) return res.status(400).json({ error: "league is required" });
  if (!/^[A-Za-z]+$/.test(type)) return res.status(400).json({ error: "bad type" });
  try {
    res.json(await ninja.overview(league, type));
  } catch (e) {
    res.status(502).json({ error: `poe.ninja: ${(e as Error).message}` });
  }
});

// Item icons for image matching. Only poe.ninja's asset host is allowed.
app.get("/api/icon", async (req, res) => {
  const url = String(req.query.url ?? "");
  if (!url.startsWith("https://assets.poe.ninja/")) return res.status(400).end();
  try {
    const { body, type } = await ninja.icon(url);
    res.setHeader("Content-Type", type);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.end(body);
  } catch {
    res.status(502).end();
  }
});

// OCR engine files are served locally so the app works without a CDN.
const nm = path.join(root, "node_modules");
app.get("/ocr/worker.min.js", (_req, res) => res.sendFile(path.join(nm, "tesseract.js/dist/worker.min.js")));
app.use("/ocr/core", express.static(path.join(nm, "tesseract.js-core")));
app.use("/ocr/lang", express.static(path.join(nm, "@tesseract.js-data/eng/4.0.0_best_int")));

async function main() {
  if (dev) {
    const { createServer } = await import("vite");
    const vite = await createServer({ root, server: { middlewareMode: true }, appType: "spa" });
    app.use(vite.middlewares);
  } else {
    const dist = path.join(root, "dist");
    app.use(express.static(dist));
    app.get("*", (_req, res) => res.sendFile(path.join(dist, "index.html")));
  }
  app.listen(PORT, "127.0.0.1", () => {
    console.log(`\n  PoE2 Stash Value is running: http://localhost:${PORT}\n`);
  });
}
main();
