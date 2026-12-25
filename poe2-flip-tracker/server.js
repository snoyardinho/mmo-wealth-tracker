import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Ninja, loadMarket } from './market.js';
import { Hourly } from './hourly.js';
import { Store } from './store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 5178;
const dataDir = process.env.DATA_DIR || path.join(here, 'data');
const MIN_REFRESH_MS = 5 * 60 * 1000; // poe.ninja itself updates about hourly
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

const store = new Store(dataDir, path.join(here, 'seed', 'flips.json'));
const ninja = new Ninja(process.env.NINJA_BASE);
const hourly = new Hourly(path.join(dataDir, 'hours.json'), process.env.EXCHANGE_BASE);
const cacheFile = path.join(dataDir, 'market.json');
let market = null, running = null;
try { market = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* first run */ }

function refresh() {
  if (market && Date.now() - Date.parse(market.at) < MIN_REFRESH_MS) return Promise.resolve(market);
  running ??= loadMarket(ninja, hourly)
    .then((m) => { market = m; fs.writeFileSync(cacheFile, JSON.stringify(m)); return m; })
    .finally(() => { running = null; });
  return running;
}

const send = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
const readBody = async (req) => { let s = ''; for await (const c of req) { s += c; if (s.length > 5e6) throw new Error('Too large'); } return JSON.parse(s); };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')) return send(res, 403, { error: 'Local use only' });
    if (url.pathname === '/api/state' && req.method === 'GET') return send(res, 200, store.state);
    if (url.pathname === '/api/state' && req.method === 'PUT') {
      const r = store.save(await readBody(req));
      return send(res, r.ok ? 200 : 409, r.state);
    }
    if (url.pathname === '/api/market' && req.method === 'GET') return send(res, 200, market);
    if (url.pathname === '/api/market' && req.method === 'POST') {
      try { return send(res, 200, await refresh()); } catch (e) { return send(res, 502, { error: e.message }); }
    }
    if (req.method !== 'GET') return send(res, 405, { error: 'Not allowed' });
    const pub = path.join(here, 'public');
    const file = path.join(pub, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
    if (!file.startsWith(pub + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'Content-Type': `${MIME[path.extname(file)] ?? 'application/octet-stream'}; charset=utf-8`, 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) { send(res, 400, { error: e.message }); }
});

const address = `http://localhost:${PORT}`;
const open = () => { if (process.env.OPEN_BROWSER && process.platform === 'win32') exec(`start "" ${address}`); };
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.log(`The flip tracker is already running at ${address}`); open(); } else { console.error(e.message); process.exitCode = 1; }
});
server.listen(PORT, '127.0.0.1', () => { console.log(`Flip tracker: ${address}  (keep this window open)`); open(); });
