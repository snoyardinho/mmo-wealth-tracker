# PoE2 Stash Value

Upload Path of Exile 2 stash screenshots and see what the stash is worth in Exalted and Divine Orbs, at live poe.ninja prices.

## Run it (Windows)

1. Install [Node.js](https://nodejs.org) (LTS, version 20 or newer). One time only.
2. Double-click `start.bat`. The first start installs packages (a minute or two), then opens http://localhost:5177.

Other systems: `npm install` then `npm start`.

## How to use

1. **Inventory**: drop one or more screenshots (the same file twice is ignored).
2. On each screenshot, drag a box exactly around the slot grid and pick the tab size (12×12, quad 24×24, or inventory 12×5). For the special Currency tab choose "Click each stack" and click the middle of each stack.
3. Press **Scan**. Each stack's icon is compared with poe.ninja's icons and the stack number is read with OCR.
4. Rows the scanner is sure about are counted. Rows marked yellow are **not counted** until you fix and press **Confirm**: the icon was close to another item, several items share one icon (Regal / Greater Regal / Perfect Regal), or the number was not read the same way twice. You can type names and numbers, add items by hand, or delete rows.
5. **Dashboard** shows the totals, sorted table, share of each item, and price quality.

## Pricing rules

- Prices: poe.ninja PoE2 exchange overview (`/poe2/api/economy/exchange/current/overview`), league picked in Settings (default: current league). Fetched by the local server, cached (memory + `.cache/`), at most once per category every 5 minutes, refreshed in the app every 5/10/15 minutes. If poe.ninja fails the last good prices are shown and marked.
- All values go through one rate: poe.ninja quotes items in Divine, `core.rates.exalted` gives Exalted per Divine. Checked: the Exalted Orb line must come out at 1 Exalted.
- Shards: 10 Transmutation / Regal / Chance / Artificer's Shards = 1 orb (poe2wiki). A shard is valued at most orb ÷ 10, unless the shard's own market is liquid and trades at least as much as the orb. Shards and orbs are separate items in the stash, each counted once.
- Confidence: "Low" below 1 Divine of recent volume, with no recent data point, or prices older than 3 h; "Check" below 10 Divine or after a 7-day move over 300%. Reasons are shown next to each price. The dashboard also shows a "reliable part only" total.
- No price = 0 and listed as "No price". Nothing is guessed. poe.ninja gives one market rate per item for PoE2 (no buy/sell split, no listing counts), so totals are estimates, not guaranteed sale value.

## Market ranking

Market → Ranking scores every priced item 0-100: 35% volume, 25% trend (steady rises count more), 25% stability (daily swings, biggest drop), 15% price per item. Flags cut the score (thin market, volatile/wild swings, crashing, spike today, big 7-day run-up, capped shard, low confidence). Labels: Trade, Keep, Watch, Avoid. Click any column to sort; filter by label, minimum volume or name. Rules live in `shared/ranking.ts`.

## Snapshots

The Snapshots tab saves the market prices of every priced item plus your stash value. The local server takes one automatically every day or every 2 days (setting) while the app is running, and you can press "Take snapshot now". Files: `data/snapshots/*.json` (keep this folder when updating the app). Pick any two snapshots to compare: stash change split into price moves vs more/fewer items, Divine vs Exalted move, market up/down count, and a sortable table of price and volume changes. Snapshots are never taken from stale cached prices.

## Develop

`npm run dev` (server + hot reload), `npm test` (calculation tests), `npm run typecheck`.

Code: `shared/` pricing + valuation (pure, tested), `server/` poe.ninja proxy/cache, `src/recognition/` image matching and OCR (no price logic), `src/components/` UI.
