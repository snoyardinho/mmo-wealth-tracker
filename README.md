# MMO wealth tracker

Tracks market trading in MMOs from screenshots, so you can see which items earn their keep
and whether your wealth is growing. One pipeline serves every game; each game only needs
an adapter file.

## How it works

1. **Screenshot** a market screen in the game (trade history or open orders).
2. **Classify:** a Claude vision model says which screen of which game it is.
3. **Extract:** the model copies every visible row, cell by cell, into a fixed JSON schema
   generated from the game's adapter file. It is told never to calculate or correct anything.
4. **Normalize:** plain code turns the copied text into records: numbers, dates, buy or sell,
   and derived values such as unit price.
5. **Check:** rules from the adapter flag suspicious rows (colour does not match the sign,
   shown price × quantity does not match the total, times out of order).
6. **Stitch:** overlapping history pages are joined without dropping real identical fills.

Milestone 1 covers steps 1 to 6 as a command-line tool. Review screens, the ledger and the
per-game page come in later milestones.

## Setup

```sh
pip install -e ".[dev]"
export ANTHROPIC_API_KEY=...   # needed only for new screenshots
```

## Commands

```sh
# Read one screenshot and print its rows
python -m tracker extract samples/eve/history-01.png --game eve

# Check every sample against its hand-checked answer file, with cost and time
python -m tracker golden --game eve --report reports/golden-eve.md

# Re-run the checks on cached results only, with no API calls
python -m tracker golden --game eve --offline

# Offline unit tests
python -m pytest
```

Every model reply is cached in `.cache/raw/`, keyed by the image, the adapter file, the
model and the effort level, so a screenshot is never paid for twice.

## Without an API key

The model call is optional. Any Claude chat can do the reading instead:

1. Run `python -m tracker prompt --game eve` and copy its output.
2. Paste it into a Claude chat together with the screenshot.
3. Save the JSON reply next to the screenshot as `<name>.raw.json`
   (for `history-01.png`, that is `history-01.raw.json`).

`extract` and `golden` use a `.raw.json` file before the cache or the API, so everything
after the reading step works the same either way.

## Adding a game

1. Write `adapters/<game>.yaml`, using `adapters/eve.yaml` as the pattern: the screens, their
   columns, how each field is parsed, the checks, and the fee rules.
2. Put sample screenshots in `samples/<game>/`, each with a hand-checked
   `<name>.expected.csv` answer file. The first line `# screen: <name>` says which screen it is.
3. Run `python -m tracker golden --game <game>` until it passes.

If a new game needs a change outside its adapter file, that change belongs in the shared
code, so every later game benefits.

## EVE notes

- The unit price on screen is rounded to whole ISK; the total is exact. Unit price is
  therefore total ÷ quantity.
- Buy or sell comes from the sign of the total and is cross-checked against its colour.
- The Client column holds other players' names and is never read or stored.
- An order is identified by item, side, station and original quantity, because the orders
  screen shows no order id. A new price on the same order means one modify.

## Status

- [x] EVE adapter, extraction, normalization, checks, stitching, golden runner
- [x] Answer files for 7 EVE samples (228 rows), still to be confirmed by hand
- [x] `.raw.json` path for reading without an API key; `history-06` passes through it
- [x] All 7 samples read without the API and passing (`reports/golden-eve.md`)

## Using it day to day (milestone 2)

```
python -m pip install -e .
python -m tracker serve          # open http://127.0.0.1:8000
```

1. Upload screenshots on the home page (pick the game; for an orders screen, give the time you took it).
   The same image uploaded twice is stored once.
2. Each screenshot waits to be read. Ask Claude in the project thread to read it; the reading is
   saved under `data/raw/<hash>.json`. (With an API key set, a "Read with the API" button appears.)
3. Open the screenshot's review page: the image sits beside every row read from it. Rows already in
   the ledger are greyed out, flagged rows are highlighted, cut-off rows are skipped.
4. Accept adds only the new rows. Overlapping pages and re-captured pages never double count, while
   real identical trades are kept. Orders screenshots also list modified, new and gone orders compared
   with the previous one.

Everything lives in `data/` (SQLite ledger, images, readings), which git ignores.

## Profit record and data safety (milestone 3)

Pages: **Inbox** (upload, accept), **Your items** (profit per item, kept for good), **Find new items**
(market scans), **Trades**, **Your data** (history gaps, fees, backups, export).

- **Profit per item** (`tracker/profit.py`): each sale is matched with the oldest unsold units bought
  before it (first in, first out). Income after broker fee and sales tax, cost with the broker fee, at
  the fee rates in force on the trade's day. Sales with no earlier buy in the history get an estimated
  cost (your average buy, or your buy order), shown as estimated. Items are grouped into making profit
  (sold at a profit in the last 14 days of history), made profit before (check again), lost money,
  cost unknown, and not sold yet.
- **Fees**: enter your real broker fee and sales tax on Your data, with the date they apply from.
  Until then the adapter's placeholders are used and every page says so.
- **Screenshot time** comes from the file name ("Screenshot 2026-11-23 041347.png"), converted from
  your computer's time to UTC. Older uploads that got the upload time are corrected on start.
- **Never losing data**:
  - `data/log.jsonl` records every upload, accept, reject, hide and fee change, append only.
    `python -m tracker rebuild --out <empty folder>` rebuilds the ledger from it plus `images/` and
    `raw/`, and compares the counts.
  - `data/backups/` gets a database copy at start-up and after every change (newest 20 plus the last of
    each day). `python -m tracker backup --export trades.zip` makes one by hand.
  - An extra folder (OneDrive, Google Drive, USB) set on Your data receives the log, readings, images,
    newest backup and a CSV export after every change.
  - "Download everything as spreadsheets" gives every table as CSV.
- **History coverage**: Your data lists stretches where no screenshot shows rows from both sides
  (a trade could be missing) and rows cut off at an image edge that no other screenshot added.
