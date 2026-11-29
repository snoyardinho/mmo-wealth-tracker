"""Local web app: upload screenshots, review what was read, accept into the ledger.

    python -m tracker serve        # then open http://127.0.0.1:8000
"""

from __future__ import annotations

import os
from datetime import datetime
from urllib.parse import quote
from html import escape
from pathlib import Path

from decimal import Decimal

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse

from .adapter import ADAPTER_DIR
from .compare import _cell
from .ledger import Ledger

STYLE = """
:root { --bg:#f6f6f3; --card:#fff; --ink:#1d1d1b; --quiet:#6b6b66; --line:#e3e2dd; --soft:#f0efea;
        --accent:#2f6fde; --good:#1f8a4c; --warn:#a86400; --bad:#c23a3a; }
@media (prefers-color-scheme: dark) { :root { --bg:#151514; --card:#1e1e1c; --ink:#ecebe7; --soft:#262623;
        --quiet:#a3a29c; --line:#34332f; --accent:#7aa5f2; --good:#4cbb7a; --warn:#e0a040; --bad:#ec6b6b; } }
* { box-sizing: border-box; }
a { color:var(--accent); text-decoration:none; } a:hover { text-decoration:underline; }
body { margin:0; font:15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; background:var(--bg); color:var(--ink); }
header { position:sticky; top:0; z-index:5; background:var(--card); border-bottom:1px solid var(--line);
         padding:10px 24px; display:flex; flex-wrap:wrap; gap:6px 22px; align-items:center; }
header .brand { color:var(--ink); font-weight:700; letter-spacing:.2px; }
header nav { display:flex; flex-wrap:wrap; gap:4px; }
header nav a { color:var(--quiet); padding:5px 10px; border-radius:6px; }
header nav a.on { color:var(--ink); background:var(--soft); font-weight:600; }
header .badge { background:var(--accent); color:#fff; border-radius:9px; padding:0 7px; font-size:12px; margin-left:4px; }
main { padding:20px 24px 60px; max-width:1400px; margin:0 auto; }
h1 { font-size:22px; margin:4px 0 14px; } h2 { font-size:18px; margin:0 0 8px; } h3 { font-size:16px; margin:0 0 8px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px 18px; margin-bottom:16px; }
.tiles { display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:12px; margin-bottom:16px; }
.tile { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:12px 14px; }
.tile .label { color:var(--quiet); font-size:13px; } .tile .value { font-size:22px; font-weight:650; margin-top:2px;
  font-variant-numeric: tabular-nums; } .tile .sub { color:var(--quiet); font-size:12px; }
.scroll { overflow-x:auto; }
table { border-collapse:collapse; width:100%; font-size:13px; }
th, td { text-align:left; padding:6px 8px; border-bottom:1px solid var(--line); vertical-align:top; }
th { color:var(--quiet); font-weight:500; white-space:nowrap; }
tbody tr:hover td { background:var(--soft); }
td.num, th.num { text-align:right; font-variant-numeric: tabular-nums; white-space:nowrap; }
td:first-child, td.nw { white-space:nowrap; }
.pill { display:inline-block; padding:0 8px; border-radius:10px; font-size:12px; border:1px solid var(--line); white-space:nowrap; }
.keep, .good { color:var(--good); border-color:var(--good); } .watch { color:var(--warn); border-color:var(--warn); }
.drop { color:var(--bad); border-color:var(--bad); }
button.link { border:none; background:none; padding:0; color:var(--quiet); text-decoration:underline; font-size:12px; cursor:pointer; }
.new, .pos { color:var(--good); } .already { color:var(--quiet); } .flag { color:var(--warn); } .bad, .neg { color:var(--bad); }
tr.flagged td { background: color-mix(in srgb, var(--warn) 12%, transparent); }
tr.dup td { color:var(--quiet); }
.split { display:grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap:16px; align-items:start; }
.split img { width:100%; border-radius:6px; border:1px solid var(--line); }
button, input, select { font:inherit; }
button { padding:7px 14px; border-radius:6px; border:1px solid var(--line); background:var(--card); color:var(--ink); cursor:pointer; }
button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
input[type=text], input[type=number], input[type=date], select { padding:6px 8px; border:1px solid var(--line);
  border-radius:6px; background:var(--card); color:var(--ink); }
.muted { color:var(--quiet); } .small { font-size:12px; }
.note { border-left:3px solid var(--warn); padding:8px 12px; background:color-mix(in srgb, var(--warn) 8%, transparent);
        border-radius:0 6px 6px 0; margin:10px 0; }
.ok { border-left-color:var(--good); background:color-mix(in srgb, var(--good) 8%, transparent); }
.bar { height:10px; border-radius:3px; background:var(--good); min-width:2px; } .bar.neg { background:var(--bad); }
details > summary { cursor:pointer; font-weight:600; }
code { font-size:12px; }
@media (max-width: 800px) { .split { grid-template-columns: 1fr; } main { padding:16px; } header { padding:10px 16px; } }
"""

NAV = [("/", "Inbox"), ("/items", "Your items"), ("/find", "Find new items"), ("/ledger", "Trades"), ("/data", "Your data")]


def page(title: str, body: str, active: str = "", waiting: int = 0) -> HTMLResponse:
    links = "".join(f'<a href="{href}" class="{"on" if href == active else ""}">{label}'
                    + (f'<span class="badge">{waiting}</span>' if href == "/" and waiting else "") + "</a>"
                    for href, label in NAV)
    return HTMLResponse(f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>{escape(title)}</title>
<style>{STYLE}</style></head><body><header><a class="brand" href="/">Wealth tracker</a>
<nav>{links}</nav></header><main>{body}</main></body></html>""")


def create_app(data_dir: Path) -> FastAPI:
    ledger = Ledger(data_dir)
    ledger.backup("start")
    app = FastAPI()
    games = sorted(p.stem for p in ADAPTER_DIR.glob("*.yaml"))
    api_ready = bool(os.environ.get("ANTHROPIC_API_KEY"))

    def show(title: str, body: str, active: str = "") -> HTMLResponse:
        s = ledger.stats()
        return page(title, body, active, s["to_review"])

    def changed() -> None:
        """After anything that changes your data: a fresh backup (and copy to your extra folder)."""
        ledger.backup("change")

    @app.get("/", response_class=HTMLResponse)
    def home(done: str = ""):
        s = ledger.stats()
        options = "".join(f'<option value="{g}">{g}</option>' for g in games)
        shots = ledger.screenshots()
        ready = sorted((x for x in shots if x["status"] == "read"), key=lambda x: x["filename"])
        waiting = sorted((x for x in shots if x["status"] == "waiting"), key=lambda x: x["filename"])
        finished = sorted((x for x in shots if x["status"] in ("accepted", "rejected")), key=lambda x: x["filename"])

        def link(shot) -> str:
            return f'<a href="/review/{shot["hash"]}">{escape(shot["filename"])}</a>'

        def kind(shot) -> str:
            return escape(_SCREEN_NAMES.get(shot["screen"] or ledger.reading_screen(shot["hash"]) or "", ""))

        parts = []
        if done:
            parts.append(f'<div class="note ok">{escape(done)}</div>')
        if ready:
            rows = "".join(f'<tr><td>{link(x)}</td><td>{kind(x)}</td><td class="muted">{_when(x["captured_at"])}</td></tr>'
                           for x in ready)
            parts.append(f"""<div class="card"><h2>Needs you: {len(ready)} ready to accept</h2>
<p class="muted">Accepting is always safe: rows already in your trades are skipped, so overlapping or repeated
screenshots never make duplicates. Open one to check it against the image, or accept them all at once.</p>
<form method="post" action="/accept-all"><button class="primary">Accept all {len(ready)}</button></form>
<div class="scroll"><table><thead><tr><th>Screenshot</th><th>What it shows</th><th>Taken</th></tr></thead>
<tbody>{rows}</tbody></table></div></div>""")
        if waiting:
            rows = "".join(f'<tr><td>{link(x)}</td><td class="muted">taken {_when(x["captured_at"])}</td></tr>'
                           for x in waiting)
            parts.append(f"""<div class="card"><h2>Waiting for Claude: {len(waiting)}</h2>
<p class="muted">Tell Claude in your project thread that there are new screenshots. Once they are read they move
up to "Needs you". If one is a mistake, open it and reject it.</p><table><tbody>{rows}</tbody></table></div>""")
        if not ready and not waiting:
            parts.append('<div class="card">All caught up: nothing needs you.</div>')
        if finished:
            rows = "".join(
                f'<tr><td>{link(x)}</td><td>{kind(x)}</td><td class="muted">{_when(x["captured_at"])}</td><td>'
                + (f'<span class="pill good">accepted, {x["rows_added"]} new rows</span>' if x["status"] == "accepted"
                   else '<span class="pill drop">rejected</span>') + '</td></tr>' for x in finished)
            parts.append(f'<details class="card"><summary>Done: {len(finished)} screenshots</summary><div class="scroll">'
                         f'<table><thead><tr><th>Screenshot</th><th>What it shows</th><th>Taken</th><th>Result</th></tr>'
                         f'</thead><tbody>{rows}</tbody></table></div></details>')

        tiles = ""
        if s["fills"]:
            from .profit import MAKING, BEFORE, item_profits
            pr = item_profits(ledger, "eve")
            tiles = _tiles([
                ("Profit made", _isk(pr["total"]), f'{_isk(pr["estimated"])} of it estimated' if pr["estimated"] else "all from real buys"),
                ("Items making profit", str(len(pr["by_status"][MAKING])),
                 f'{len(pr["by_status"][BEFORE])} more made profit before'),
                ("Trades recorded", f'{s["fills"]:,}', f'{_day(pr["oldest"])} to {_day(pr["newest"])}'),
                ("Last backup", _ago(ledger.backups()[-1]) if ledger.backups() else "none", "see Your data"),
            ])
        return show("Wealth tracker", f"""<h1>Inbox</h1>{tiles}{"".join(parts)}
<div class="card"><h2>Upload screenshots</h2>
<form action="/upload" method="post" enctype="multipart/form-data">
<p><input type="file" name="files" multiple accept="image/png,image/jpeg,image/webp" required></p>
<p><label>Game <select name="game">{options}</select></label></p>
<details><summary class="muted small" style="font-weight:400">Taken at a different time than the file name says?</summary>
<p><label>Taken at <input type="datetime-local" name="captured_at"></label></p></details>
<p><button class="primary">Upload</button></p></form>
<p class="muted small">The same image uploaded twice is stored once. The time a screenshot was taken comes from its file
name (like "Screenshot 2026-11-23 041347.png"), so keep the names your screenshot tool gives.</p></div>""", "/")

    @app.post("/accept-all")
    def accept_all():
        added, count = 0, 0
        for shot in sorted(ledger.screenshots("read"), key=lambda x: x["filename"]):
            added += ledger.accept(shot["hash"])
            count += 1
        if count:
            changed()
        msg = f"Accepted {count} screenshot{'s' if count != 1 else ''}: {added} new rows added."
        return RedirectResponse(f"/?done={quote(msg)}", status_code=303)

    @app.post("/upload")
    async def upload(files: list[UploadFile] = File(...), game: str = Form(...), captured_at: str = Form("")):
        when = captured_at.replace("T", " ") + ":00" if captured_at else None
        for f in files:
            try:
                ledger.add_screenshot(game, await f.read(), f.filename or "screenshot", when)
            except ValueError as e:
                raise HTTPException(400, f"{f.filename}: {e}")
        return RedirectResponse("/", status_code=303)

    @app.get("/image/{h}")
    def image(h: str):
        if not ledger.screenshot(h):
            raise HTTPException(404)
        return FileResponse(ledger.image_path(h))

    @app.get("/review/{h}", response_class=HTMLResponse)
    def review(h: str):
        try:
            view = ledger.preview(h)
        except KeyError:
            raise HTTPException(404)
        shot = view["shot"]
        img = f'<img src="/image/{h}" alt="{escape(shot["filename"])}">'
        if not view["read"]:
            read_button = ('<form method="post" action="/review/{h}/read"><button class="primary">Read with the API'
                           '</button></form>').format(h=h) if api_ready else ""
            return show(shot["filename"], f"""<div class="split"><div>{img}</div><div class="card">
<h2>Not read yet</h2>
<p>Ask Claude in your project thread to read it. The reading is saved as
<code>{escape(str(ledger.raw_path(h)))}</code>, then this page shows every row for review.</p>{read_button}
<form method="post" action="/review/{h}/reject"><button>Reject: not needed</button></form></div></div>""", "/")
        return show(shot["filename"], f'<div class="split"><div>{img}</div><div>{_review_panel(h, view)}</div></div>', "/")

    @app.post("/review/{h}/read")
    def read(h: str):
        ledger.read_with_api(h)
        return RedirectResponse(f"/review/{h}", status_code=303)

    @app.post("/review/{h}/accept")
    def accept(h: str):
        ledger.accept(h)
        changed()
        return RedirectResponse(f"/review/{h}", status_code=303)

    @app.post("/review/{h}/reject")
    def reject(h: str):
        ledger.reject(h)
        changed()
        return RedirectResponse("/", status_code=303)

    @app.get("/items", response_class=HTMLResponse)
    def items_page(game: str = "eve"):
        from .profit import item_profits
        from .rank import rank
        return show("Your items", _items_page(game, item_profits(ledger, game), rank(ledger, game),
                                               ledger.coverage(game), ledger), "/items")

    @app.get("/item", response_class=HTMLResponse)
    def item_page(name: str, game: str = "eve"):
        from .profit import item_profits
        from .rank import rank
        return show(name, _item_page(game, name, item_profits(ledger, game, include_hidden=True), rank(ledger, game),
                                     ledger), "/items")

    @app.get("/find", response_class=HTMLResponse)
    def find_page(game: str = "eve"):
        from .rank import rank
        return show("Find new items", _rank_page(game, rank(ledger, game)), "/find")

    @app.get("/rank")
    def rank_moved(game: str = "eve"):
        return RedirectResponse(f"/items?game={quote(game)}", status_code=307)

    @app.post("/rank/ignore")
    def ignore(game: str = Form(...), item: str = Form(...), ignore: str = Form("1"), back: str = Form("/items")):
        ledger.set_ignored(game, item, ignore == "1")
        changed()
        return RedirectResponse(back if back.startswith("/") else "/items", status_code=303)

    @app.get("/ledger", response_class=HTMLResponse)
    def ledger_page(game: str = "eve", item: str = "", side: str = ""):
        fills = [f for f in ledger.fills(game, limit=1_000_000)
                 if (not item or item.lower() in f["item"].lower()) and (not side or f["side"] == side)]
        rows = "".join(
            f'<tr><td>{f["time"]}</td><td>{_item_link(game, f["item"])}</td>'
            f'<td><span class="pill {"good" if f["side"] == "sell" else ""}">{f["side"]}</span></td>'
            f'<td class="num">{f["quantity"]:,}</td><td class="num">{_money(f["unit_price"])}</td>'
            f'<td class="num">{_money(f["total"])}</td><td class="muted">{escape(f["location"])}</td></tr>'
            for f in fills)
        sides = "".join(f'<option value="{v}" {"selected" if v == side else ""}>{label}</option>'
                        for v, label in (("", "buys and sales"), ("buy", "buys"), ("sell", "sales")))
        return show("Trades", f"""<h1>Trades</h1><div class="card">
<form method="get" action="/ledger" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
<input type="hidden" name="game" value="{escape(game)}">
<input type="text" name="item" value="{escape(item)}" placeholder="item name contains">
<select name="side">{sides}</select><button>Filter</button>
<span class="muted">{len(fills):,} trades shown. Totals are what the game shows, before fees.</span></form></div>
<div class="card scroll"><table><thead><tr><th>Time (EVE)</th><th>Item</th><th>Side</th><th class="num">Qty</th>
<th class="num">Unit price</th><th class="num">Total</th><th>Location</th></tr></thead><tbody>{rows}</tbody></table></div>""",
                    "/ledger")

    @app.get("/data", response_class=HTMLResponse)
    def data_page(game: str = "eve", done: str = ""):
        return show("Your data", _data_page(game, ledger, done), "/data")

    @app.post("/data/backup")
    def backup_now():
        ledger.backup("button")
        err = ledger.last_mirror_error
        return RedirectResponse("/data?done=" + quote(err or "Backup made."), status_code=303)

    @app.post("/data/mirror")
    def set_mirror(folder: str = Form("")):
        folder = folder.strip().strip('"')
        if folder and not Path(folder).expanduser().is_dir():
            return RedirectResponse("/data?done=" + quote(f"Folder not found: {folder}"), status_code=303)
        ledger.set_setting("mirror_folder", folder)
        ledger.backup("mirror set")
        err = ledger.last_mirror_error
        msg = err or (f"Everything is now copied to {folder} after each change." if folder else "Extra copy turned off.")
        return RedirectResponse("/data?done=" + quote(msg), status_code=303)

    @app.post("/data/fees")
    def set_fees(game: str = Form("eve"), since: str = Form(...), broker: str = Form(...), tax: str = Form(...)):
        try:
            b, t = Decimal(broker.replace(",", ".")), Decimal(tax.replace(",", "."))
        except ArithmeticError:
            return RedirectResponse("/data?done=" + quote("Fees must be numbers, like 1.5"), status_code=303)
        ledger.set_fees(game, since, b, t)
        changed()
        return RedirectResponse("/data?done=" + quote(f"Fees from {since}: broker {b}%, sales tax {t}%."),
                                status_code=303)

    @app.post("/data/gap-checked")
    def gap_checked(after: str = Form(...), before: str = Form(...)):
        checked = set(filter(None, ledger.setting("checked_gaps").split("|")))
        checked.add(f"{after}~{before}")
        ledger.set_setting("checked_gaps", "|".join(sorted(checked)))
        changed()
        return RedirectResponse("/data", status_code=303)

    @app.get("/export.zip")
    def export():
        from fastapi.responses import Response
        name = f"wealth-tracker-{datetime.now():%Y-%m-%d}.zip"
        return Response(ledger.export_zip(), media_type="application/zip",
                        headers={"Content-Disposition": f'attachment; filename="{name}"'})

    return app


def _money(v) -> str:
    from decimal import Decimal
    d = Decimal(str(v))
    return f"{d:,.2f}" if d != d.to_integral_value() else f"{int(d):,}"


def _review_panel(h: str, view: dict) -> str:
    shot, screen = view["shot"], view["screen"]
    counts = view["counts"]
    summary = [f'{counts.get("new", 0)} new', f'{counts.get("already in ledger", 0)} already in the ledger']
    if view["flag_count"]:
        summary.append(f'<span class="flag">{view["flag_count"]} flagged</span>')
    if view["partial"]:
        summary.append(f'{len(view["partial"])} cut off by the image edge, skipped')
    if view.get("assumed_location"):
        summary.append(f'no station in the image, so assumed {escape(view["assumed_location"])}')
    if view["errors"]:
        summary.append(f'<span class="bad">{len(view["errors"])} unreadable</span>')
    cols = [c for c in screen.fields if c not in ("shown_unit_price",)] + list(screen.derive)
    if screen.sections:
        cols.insert(0, "side")
    head = "".join(f"<th>{c.replace('_', ' ')}</th>" for c in cols) + "<th>status</th>"
    body = []
    for r in view["rows"]:
        rec = r["record"]
        cls = "flagged" if r["flags"] else ("dup" if r["status"] != "new" else "")
        cells = "".join(f'<td class="{"num" if isinstance(rec.get(c), (int, float)) or c in ("total", "price", "unit_price") else ""}">'
                        f'{escape(_money(rec[c]) if c in ("total", "price", "unit_price") else _cell(rec.get(c)))}</td>'
                        for c in cols)
        note = "".join(f'<div class="flag">{escape(f)}</div>' for f in r["flags"])
        body.append(f'<tr class="{cls}">{cells}<td>{r["status"]}{note}</td></tr>')
    for e in view["errors"]:
        body.append(f'<tr class="flagged"><td colspan="{len(cols) + 1}" class="bad">Row {e["row"] + 1}: '
                    f'{escape(e["error"])}</td></tr>')
    changes = ""
    if "changes" in view:
        c = view["changes"]
        if c["previous"]:
            mods = "".join(f'<li>{escape(m["record"]["item"])} ({m["record"]["side"]}): '
                           f'{_money(m["old_price"])} to {_money(m["record"]["price"])}</li>' for m in c["modified"])
            changes = (f'<div class="card"><b>Compared with the orders screenshot from {c["previous"]}</b>'
                       f'<p>{len(c["modified"])} modified, {len(c["new"])} new, {len(c["gone"])} gone '
                       f'(filled or cancelled).</p><ul>{mods}</ul></div>')
        else:
            changes = '<div class="card muted">First orders screenshot: nothing to compare with yet.</div>'
    if shot["status"] == "accepted":
        actions = f'<p class="new">Accepted on {shot["decided_at"]}: {shot["rows_added"]} rows added.</p>'
    elif shot["status"] == "rejected":
        actions = '<p class="bad">Rejected.</p>'
    else:
        actions = (f'<form method="post" action="/review/{h}/accept" style="display:inline"><button class="primary">'
                   f'Accept {counts.get("new", 0) if screen.makes == "fill" else len(view["rows"])} rows</button></form> '
                   f'<form method="post" action="/review/{h}/reject" style="display:inline"><button>Reject</button></form>')
    return (f'<div class="card"><h2 style="margin-top:0">{escape(shot["filename"])}</h2>'
            f'<p>{escape(screen.name)} screen. {", ".join(summary)}.</p>{actions}</div>{changes}'
            f'<div class="card"><table><tr>{head}</tr>{"".join(body)}</table></div>')


def _isk(v) -> str:
    if v is None:
        return "-"
    v = float(v)
    for unit, size in (("B", 1e9), ("M", 1e6), ("k", 1e3)):
        if abs(v) >= size:
            return f"{v / size:,.1f}{unit}"
    return f"{v:,.0f}" if abs(v) >= 10 else f"{v:,.2f}"


def _pct1(v) -> str:
    return "-" if v is None else f"{v:.1%}"


def _pct(v) -> str:
    return "-" if v is None else f"{v:.0%}"


def _rank_page(game: str, r: dict) -> str:

    def ignore_form(item: str, on: bool) -> str:
        return _ignore_form(game, item, on, f"/find?game={quote(game)}")

    def market_cell(it) -> str:
        if not it.market:
            return '<td class="muted">not scanned</td>'
        return (f'<td class="num">{_pct(it.m_margin_pct)} <span class="muted">'
                f'({it.m_trades_per_day[0]}/{it.m_trades_per_day[1]} trades, {it.m_move_7d:.0f}% move)</span></td>')

    mine, unknown = [], []
    for it in r["items"]:
        if it.verdict == "not enough data":
            unknown.append(f'<tr><td>{escape(it.item)}</td><td class="muted">{escape(it.reason)} {ignore_form(it.item, True)}</td></tr>')
            continue
        mine.append(
            f'<tr><td><span class="pill {it.verdict.split()[0]}">{it.verdict}</span></td><td>{_item_link(game, it.item)}</td>'
            f'<td class="num">{_pct(it.margin_pct)}</td><td class="num">{_isk(it.profit_per_day)}</td>'
            f'<td class="num">{_isk(it.tied_up) if it.tied_up else "-"}</td><td class="num">{_pct(it.weekly_return)}</td>'
            f'<td class="num">{f"{it.changes_per_week:,.0f}" if r["snapshots"] > 1 else "-"}</td>{market_cell(it)}'
            f'<td class="muted">{escape(it.reason)} {ignore_form(it.item, True)}</td></tr>')

    tries = []
    for it in r["to_try"]:
        tries.append(
            f'<tr><td>{escape(it.item)}{f"<div class=muted>like {escape(it.like)}</div>" if it.like else ""}</td>'
            f'<td class="num">{_isk(Decimal(it.market["buy_price"]))}</td><td class="num">{_isk(Decimal(it.market["sell_price"]))}</td>'
            f'<td class="num">{_pct(it.m_margin_pct)}</td>'
            f'<td class="num">{it.m_trades_per_day[0]} / {it.m_trades_per_day[1]}</td>'
            f'<td class="num">{it.m_units_per_day:,}</td><td class="num">{_isk(it.est_profit_per_day)}</td>'
            f'<td class="num">{_isk(it.est_isk_needed)}</td><td class="num">{_pct(it.est_weekly_return)}</td>'
            f'<td class="num">{it.m_move_7d:.0f}%</td><td class="muted">{escape(it.reason)}</td></tr>')

    if r["to_try"]:
        try_table = f"""<table><tr><th>Item</th><th>Buy</th><th>Sell</th><th>Margin</th>
<th>Trades/day<br>buys / sells</th><th>Units/day</th><th>Your profit/day</th><th>ISK needed</th><th>Weekly return</th>
<th>7d move</th><th>Why</th></tr>{"".join(tries)}</table>"""
    elif r["market_scans"]:
        try_table = '<p class="muted">Nothing in your market scans passes all the checks. Scan another market group.</p>'
    else:
        try_table = ('<p class="muted">No market scans yet. Upload a screenshot of the Adam4EVE "Buy/sell spread within a '
                     'market" table for your station, and the items worth trying show up here.</p>')

    skipped = ""
    if r["skipped"]:
        skipped = (f'<details class="card"><summary>{len(r["skipped"])} scanned items skipped, and why</summary><table>'
                   + "".join(f'<tr><td>{escape(it.item)}</td><td class="num">{_pct(it.m_margin_pct)}</td>'
                             f'<td class="muted">{escape(it.reason)}</td></tr>' for it in r["skipped"])
                   + "</table></details>")

    unknown_block = (f'<details class="card"><summary>{len(unknown)} items you traded without enough data yet</summary>'
                     f'<table>{"".join(unknown)}</table></details>') if unknown else ""
    share_text = (f'{r["share"]:.0%} (your real share, measured below)' if r["share_measured"]
                  else f'{r["share"]:.0%} (a guess until two of your items are scanned)')
    c = r["compare"]
    if c["rows"]:
        def sp(v):
            return "-" if v is None else f"{v:+.0%}"
        crow = "".join(
            f'<tr><td>{escape(x["item"])}</td><td class="num">{_pct(x["m_margin"])}</td><td class="num">{_pct(x["your_margin"])}</td>'
            f'<td class="num">{sp(x["buy_vs_market"])}</td><td class="num">{sp(x["sell_vs_market"])}</td>'
            f'<td class="num">{_pct1(x["buy_share"])}</td>'
            f'<td class="num">{_pct1(x["sell_share"])}</td></tr>'
            for x in c["rows"])
        if c["correlation"] is not None:
            corr = (f' Across {c["pairs"]} items, the market margin and your margin move together with a correlation of '
                    f'{c["correlation"]:.2f} (1 = perfectly, 0 = not at all).')
        else:
            corr = ' Correlation needs at least 3 items that you trade and that were scanned.'
        compare = (f'<div class="card"><h3 style="margin-top:0">Adam4EVE versus your real results</h3><p class="muted">'
                   f'Items you trade that also appear in a market scan. Buy/sell vs market: how your average prices compare '
                   f'with the scanned ones (minus = cheaper). Your share: your units a day as a part of all units sold into '
                   f'buy orders (buys) or bought from sell orders (sales). Your trades and the scan cover different days, so '
                   f'treat it as a rough guide.{corr}</p><table><tr><th>Item</th><th>Market margin</th><th>Your margin</th>'
                   f'<th>Your buy vs market</th><th>Your sell vs market</th><th>Your share of buys</th><th>Your share of sales</th>'
                   f'</tr>{crow}</table>'
                   + ('' if c["shares_used"] >= 2 else
                      '<p class="muted">Only one of your items is in the scans so far. Scan the market groups you trade in '
                      '(like Heavy Missiles) so more of your items line up and the estimates use your real share.</p>')
                   + '</div>')
    else:
        compare = ('<div class="card muted"><b>Adam4EVE versus your real results:</b> none of your items are in a market scan '
                   'yet. Scan the market groups you trade in, like Heavy Missiles.</div>')
    keep = [it for it in r["items"] if it.verdict == "keep"]
    profile = ""
    if keep:
        lo, hi = min(it.buy_price for it in keep), max(it.buy_price for it in keep)
        fams = ", ".join(f"<b>{escape(f)}</b> ({n} items)" for f, n in r["families"])
        profile = (f'<div class="card"><b>Your best items, and where to look for more</b><p>{len(keep)} items to keep. They cost '
                   f'{_isk(lo)} to {_isk(hi)} ISK each and make {min(it.margin_pct for it in keep):.0%} to '
                   f'{max(it.margin_pct for it in keep):.0%} after fees.'
                   + (f' Most of them are {fams}: scan that market group on Adam4EVE next, so its relatives get '
                      f'checked here.' if fams else '')
                   + ' A candidate that shares name words with one of these is marked "like" and ranks higher.</p></div>')

    hidden = ""
    if r["ignored"]:
        hidden = ('<div class="card muted"><b>Hidden as personal trades:</b> '
                  + ", ".join(f'{escape(it.item)} {ignore_form(it.item, False)}' for it in r["ignored"]) + '</div>')
    snap = (f'{r["snapshots"]} orders screenshot{"s" if r["snapshots"] != 1 else ""}'
            if r["snapshots"] else "no orders screenshot yet")
    scans = (f'{r["scanned_items"]} items from {r["market_scans"]} market scan screenshot'
             f'{"s" if r["market_scans"] != 1 else ""} (newest {r["latest_scan"]})' if r["market_scans"] else "no market scans yet")
    return f"""<h1>Find new items</h1><div class="card"><h2>Which items to focus on ({escape(game)})</h2>
<p>Based on {r["days"]:.1f} days of your trades, {snap}, and {scans}.
Fees assumed: broker {float(r["broker"]):.1%} on every order, sales tax {float(r["tax"]):.1%} on sales.</p>
<p class="muted">Margin = what you keep per unit after fees, compared with what you paid. Weekly return = a week's
profit divided by the ISK it ties up: the best measure for growing wealth passively. Market = the same item in the
newest market scan: margin after fees, trades a day filling buy orders / sell orders, and the biggest 7-day price move.</p></div>
{profile}
<div class="card"><h3 style="margin-top:0">Items to try</h3><p class="muted">From your market scans: at least 15% after
fees, at least 5 trades a day into buy orders and 10 from sell orders, and no price move over 20% this week. Profit
and ISK needed assume you win {share_text} of the daily trade. Start with one small order each.</p>{try_table}</div>
{skipped}{compare}
<details class="card"><summary>How your items rank on averages ({len(mine)} items)</summary><div class="scroll"><table><tr><th>Verdict</th><th>Item</th><th>Margin</th>
<th>Profit/day</th><th>ISK tied up</th><th>Weekly return</th><th>Price changes/wk</th><th>Market now</th><th>Why</th></tr>
{"".join(mine)}</table></div></details>
{unknown_block}{hidden}"""


_SCREEN_NAMES = {"transactions": "trade history", "orders": "your orders", "market_scan": "market scan (Adam4EVE)"}


def _when(t: str | None) -> str:
    return escape(t[:16]) if t else "-"


def _day(t: str | None) -> str:
    return t[:10] if t else "-"


def _ago(path: Path) -> str:
    secs = datetime.now().timestamp() - path.stat().st_mtime
    if secs < 120:
        return "just now"
    if secs < 7200:
        return f"{secs / 60:.0f} min ago"
    if secs < 172800:
        return f"{secs / 3600:.0f} h ago"
    return f"{secs / 86400:.0f} days ago"


def _tiles(tiles: list[tuple[str, str, str]]) -> str:
    return '<div class="tiles">' + "".join(
        f'<div class="tile"><div class="label">{escape(a)}</div><div class="value">{b}</div>'
        f'<div class="sub">{escape(c)}</div></div>' for a, b, c in tiles) + "</div>"


def _item_link(game: str, item: str) -> str:
    return f'<a href="/item?game={quote(game)}&name={quote(item)}">{escape(item)}</a>'


def _signed(v) -> str:
    if v is None:
        return "-"
    cls = "pos" if v > 0 else "neg" if v < 0 else ""
    return f'<span class="{cls}">{_isk(v)}</span>'


def _ignore_form(game: str, item: str, on: bool, back: str) -> str:
    return (f'<form method="post" action="/rank/ignore" style="display:inline">'
            f'<input type="hidden" name="game" value="{escape(game)}"><input type="hidden" name="item" value="{escape(item)}">'
            f'<input type="hidden" name="ignore" value="{"1" if on else "0"}"><input type="hidden" name="back" value="{escape(back)}">'
            f'<button class="link">{"personal, hide" if on else "show again"}</button></form>')


def _market_now(it) -> str:
    """The newest market scan for an item you trade, in one cell."""
    from .rank import MAX_REAL_MARGIN
    if it is None or not it.market:
        return '<span class="muted">not scanned</span>'
    if it.m_margin_pct is not None and it.m_margin_pct > MAX_REAL_MARGIN:
        return (f'<span class="muted">top buy order is a lowball, so the spread says nothing (scanned '
                f'{_day(it.market["captured_at"])})</span>')
    return (f'{_pct(it.m_margin_pct)} after fees <span class="muted small">({it.m_trades_per_day[0]}/'
            f'{it.m_trades_per_day[1]} trades a day, scanned {_day(it.market["captured_at"])})</span>')


def _weekly_chart(weekly: dict) -> str:
    if not weekly:
        return ""
    top = max(abs(float(v)) for v in weekly.values()) or 1.0
    rows = "".join(
        f'<tr><td>week of {w}</td><td class="num">{_signed(v)}</td><td style="width:60%">'
        f'<div class="bar {"neg" if v < 0 else ""}" style="width:{abs(float(v)) / top * 100:.0f}%"></div></td></tr>'
        for w, v in weekly.items())
    return f'<table><tbody>{rows}</tbody></table>'


def _coverage_note(cov: dict, checked: set[str]) -> str:
    gaps = [g for g in cov["gaps"] if f'{g["after"]}~{g["before"]}' not in checked]
    if not gaps and not cov["cut_off"]:
        return ""
    n = len(gaps) + len(cov["cut_off"])
    return (f'<div class="note">Your trade history may be missing trades in {n} place{"s" if n != 1 else ""}. '
            f'<a href="/data">See where on Your data</a>.</div>')


def _items_page(game: str, pr: dict, rk: dict, cov: dict, ledger: Ledger) -> str:
    from .profit import BEFORE, LOST, MAKING, RECENT_DAYS, UNKNOWN, UNSOLD
    ranked = {it.item: it for it in rk["items"]}
    by = pr["by_status"]
    back = f"/items?game={quote(game)}"
    if not pr["items"]:
        return ('<h1>Your items</h1><div class="card">No trades yet. Upload screenshots of your trade history '
                '(Wallet, Transactions) on the Inbox page.</div>')

    checked = set(filter(None, ledger.setting("checked_gaps").split("|")))
    head = _tiles([
        ("Profit made", _signed(pr["total"]),
         f'{_isk(pr["estimated"])} of it estimated' if pr["estimated"] else "all matched with real buys"),
        ("Last 7 days", _signed(pr["last7"]), f'up to your newest trade, {_day(pr["newest"])}'),
        ("Making profit now", str(len(by[MAKING])), f'sold in the last {RECENT_DAYS} days'),
        ("Made profit before", str(len(by[BEFORE])), "worth checking again"),
        ("Bought, not sold yet", _isk(pr["stock_cost"]), "what that stock cost you"),
    ])
    broker, tax = ledger.fees_at(game)
    yours = any(f["yours"] for f in ledger.fee_rules(game))
    fee_note = ("" if yours else
                f'<div class="note">Fees are placeholders (broker {float(broker):.1%}, sales tax {float(tax):.1%}). Your '
                f'real fees are probably lower, which makes every profit here bigger. <a href="/data#fees">Enter your '
                f'real fees</a>.</div>')

    def verdict(name: str) -> str:
        r = ranked.get(name)
        if not r or not r.verdict or r.verdict == "not enough data":
            return ""
        return f'<span class="pill {r.verdict.split()[0]}" title="{escape(r.reason)}">{r.verdict}</span>'

    def making_rows(lst) -> str:
        out = []
        for it in lst:
            r = ranked.get(it.item)
            out.append(
                f'<tr><td>{_item_link(game, it.item)}</td><td>{verdict(it.item)}</td><td class="num">{_signed(it.total)}'
                + (' <span class="muted small" title="part of the cost is estimated">est.</span>' if it.est_profit else "")
                + f'</td><td class="num">{_pct(it.margin)}</td><td class="num">{it.sold:,}</td>'
                f'<td class="num">{_isk(r.profit_per_day) if r else "-"}</td>'
                f'<td class="num">{_pct(r.weekly_return) if r else "-"}</td><td class="nw">{_day(it.last_sell)}</td>'
                f'<td>{_market_now(r)}</td><td class="muted small">{escape(r.reason) if r else ""} '
                f'{_ignore_form(game, it.item, True, back)}</td></tr>')
        return "".join(out)

    sections = []
    if by[MAKING]:
        sections.append(f"""<div class="card"><h2>Making profit</h2><p class="muted">Sold at a profit in the last
{RECENT_DAYS} days of your history. Keep their orders up. Profit/day and weekly return come from your average prices;
weekly return is a week's profit divided by the ISK the item ties up.</p><div class="scroll"><table><thead><tr>
<th>Item</th><th>Verdict</th><th class="num">Profit made</th><th class="num">Margin</th><th class="num">Units sold</th>
<th class="num">Profit/day</th><th class="num">Weekly return</th><th>Last sale</th><th>Market now</th><th>Why</th>
</tr></thead><tbody>{making_rows(by[MAKING])}</tbody></table></div></div>""")
    if by[BEFORE]:
        rows = []
        for it in by[BEFORE]:
            r = ranked.get(it.item)
            if r and r.market:
                fresh = it.last_sell and r.market["captured_at"][:10] >= it.last_sell[:10]
                todo = (f'Market now {_pct(r.m_margin_pct)} after fees: '
                        + ("worth trying again." if (r.m_margin_pct or 0) >= 0.10 else "thin, wait.")
                        if fresh else "Scan its market group again: the scan is older than your last sale.")
            else:
                todo = "Scan its market group on Adam4EVE to see if it pays again."
            rows.append(f'<tr><td>{_item_link(game, it.item)}</td><td class="num">{_signed(it.total)}</td>'
                        f'<td class="num">{_pct(it.margin)}</td><td class="nw">{_day(it.last_sell)} '
                        f'<span class="muted small">({it.days_since_sale:.0f} days before your newest trade)</span></td>'
                        f'<td>{_market_now(r)}</td><td>{todo}</td></tr>')
        sections.append(f"""<div class="card"><h2>Made profit before: check again</h2><p class="muted">These paid
off, but you have not sold any lately. Markets shift, so they stay here for good: check them now and then.</p>
<div class="scroll"><table><thead><tr><th>Item</th><th class="num">Profit made</th><th class="num">Margin</th>
<th>Last sale</th><th>Market now</th><th>What to do</th></tr></thead><tbody>{"".join(rows)}</tbody></table></div></div>""")
    if by[LOST]:
        rows = "".join(f'<tr><td>{_item_link(game, it.item)}</td><td class="num">{_signed(it.total)}</td>'
                       f'<td class="num">{_pct(it.margin)}</td><td>{_day(it.last_sell)}</td>'
                       f'<td>{_ignore_form(game, it.item, True, back)}</td></tr>' for it in by[LOST])
        sections.append(f"""<div class="card"><h2>Lost money</h2><p class="muted">Sales brought in less than the units
cost, fees included.</p><table><thead><tr><th>Item</th><th class="num">Result</th><th class="num">Margin</th><th>Last sale</th>
<th></th></tr></thead><tbody>{rows}</tbody></table></div>""")
    if by[UNKNOWN]:
        rows = "".join(f'<tr><td>{_item_link(game, it.item)}</td><td class="num">{it.sold:,}</td>'
                       f'<td class="num">{_isk(it.income)}</td><td>{_day(it.last_sell)}</td>'
                       f'<td>{_ignore_form(game, it.item, True, back)}</td></tr>' for it in by[UNKNOWN])
        sections.append(f"""<div class="card"><h2>Sold, but the cost is unknown</h2><p class="muted">You bought these
before your oldest trade screenshot ({_day(pr["oldest"])}), so there is nothing to work out a profit from yet. Upload
older pages of your trade history and they move up with a real profit. Ships or items you sold for yourself can be
hidden.</p><table><thead><tr><th>Item</th><th class="num">Units sold</th><th class="num">Brought in after fees</th>
<th>Last sale</th><th></th></tr></thead><tbody>{rows}</tbody></table></div>""")
    if by[UNSOLD]:
        rows = "".join(f'<tr><td>{_item_link(game, it.item)}</td><td class="num">{it.stock:,}</td>'
                       f'<td class="num">{_isk(it.stock_cost)}</td><td>{_day(it.last_buy)}</td></tr>' for it in by[UNSOLD])
        sections.append(f"""<details class="card"><summary>Bought, not sold yet: {len(by[UNSOLD])} items</summary>
<table><thead><tr><th>Item</th><th class="num">Units</th><th class="num">Cost with fees</th><th>Last buy</th></tr></thead>
<tbody>{rows}</tbody></table></details>""")
    hidden = rk["ignored"]
    if hidden:
        sections.append('<div class="card muted"><b>Hidden as personal trades:</b> '
                        + ", ".join(f'{escape(it.item)} {_ignore_form(game, it.item, False, back)}' for it in hidden)
                        + '</div>')
    weekly = (f'<details class="card"><summary>Profit by week</summary><p class="muted small">By the week each sale '
              f'happened.</p>{_weekly_chart(pr["weekly"])}</details>') if pr["weekly"] else ""
    return (f'<h1>Your items</h1><p class="muted">Every item you have traded, kept for good, with the profit it really '
            f'made after fees. History from {_day(pr["oldest"])} to {_day(pr["newest"])}.</p>{head}{fee_note}'
            f'{_coverage_note(cov, checked)}{"".join(sections)}{weekly}')


def _item_page(game: str, name: str, pr: dict, rk: dict, ledger: Ledger) -> str:
    it = pr["items"].get(name)
    r = next((x for x in rk["items"] + rk["to_try"] + rk["skipped"] + rk["ignored"] if x.item == name), None)
    parts = [f'<p class="muted"><a href="/items?game={quote(game)}">Your items</a> /</p><h1>{escape(name)}</h1>']
    if it:
        parts.append(_tiles([
            ("Profit made", _signed(it.total), f"{_isk(it.est_profit)} of it estimated" if it.est_profit else it.status),
            ("Margin after fees", _pct(it.margin), "profit / what the sold units cost"),
            ("Bought", f"{it.bought:,}", f"avg {_isk(it.avg_buy)} each with fee" if it.avg_buy else "none in your history"),
            ("Sold", f"{it.sold:,}", f"avg {_isk(it.avg_sell)} each after fees" if it.avg_sell else "none yet"),
            ("Still in stock", f"{it.stock:,}", f"cost {_isk(it.stock_cost)}" if it.stock else "from your history"),
        ]))
    if r and r.verdict:
        parts.append(f'<div class="card"><span class="pill {r.verdict.split()[0]}">{escape(r.verdict)}</span> '
                     f'{escape(r.reason)}</div>')
    if it and it.sales:
        rows = "".join(
            f'<tr><td>{s.time}</td><td class="num">{s.quantity:,}</td><td class="num">{_isk(s.income)}</td>'
            f'<td class="num">{_isk(s.cost)}</td><td class="num">{_signed(s.profit)}</td><td class="muted small">'
            + (f"cost of {s.estimated_units:,} units estimated" if s.estimated_units else "")
            + (" cost unknown" if not s.cost else "") + "</td></tr>" for s in reversed(it.sales))
        parts.append(f"""<div class="card"><h2>Sales</h2><p class="muted small">Each sale matched with the oldest units
you still had (first in, first out). Income is after broker fee and sales tax; cost includes the broker fee.</p>
<div class="scroll"><table><thead><tr><th>Time (EVE)</th><th class="num">Units</th><th class="num">Income</th>
<th class="num">Cost</th><th class="num">Profit</th><th></th></tr></thead><tbody>{rows}</tbody></table></div></div>""")
    fills = ledger.db.execute("SELECT * FROM fills WHERE game = ? AND item = ? AND side = 'buy' ORDER BY time DESC",
                              (game, name)).fetchall()
    if fills:
        rows = "".join(f'<tr><td>{f["time"]}</td><td class="num">{f["quantity"]:,}</td><td class="num">'
                       f'{_money(f["unit_price"])}</td><td class="num">{_money(f["total"])}</td>'
                       f'<td class="muted">{escape(f["location"])}</td></tr>' for f in fills)
        parts.append(f'<div class="card"><h2>Buys</h2><div class="scroll"><table><thead><tr><th>Time (EVE)</th>'
                     f'<th class="num">Units</th><th class="num">Unit price</th><th class="num">Total</th><th>Where</th>'
                     f'</tr></thead><tbody>{rows}</tbody></table></div></div>')
    orders = ledger.db.execute("SELECT * FROM order_snapshots WHERE game = ? AND item = ? ORDER BY captured_at DESC",
                               (game, name)).fetchall()
    if orders:
        rows = "".join(f'<tr><td>{_when(o["captured_at"])}</td><td>{o["side"]}</td><td class="num">{_money(o["price"])}</td>'
                       f'<td class="num">{o["remaining_quantity"]:,} / {o["original_quantity"]:,}</td></tr>' for o in orders)
        parts.append(f'<div class="card"><h2>Your orders, as screenshotted</h2><table><thead><tr><th>Seen (UTC)</th>'
                     f'<th>Side</th><th class="num">Price</th><th class="num">Left / ordered</th></tr></thead>'
                     f'<tbody>{rows}</tbody></table></div>')
    scans = ledger.db.execute("SELECT * FROM market_scans WHERE game = ? AND item = ? ORDER BY captured_at DESC",
                              (game, name)).fetchall()
    if scans:
        from .rank import _margin_pct
        broker, tax = ledger.fees_at(game)
        rows = "".join(
            f'<tr><td>{_when(m["captured_at"])}</td><td class="num">{_isk(Decimal(m["buy_price"]))}</td>'
            f'<td class="num">{_isk(Decimal(m["sell_price"]))}</td>'
            f'<td class="num">{_pct(_margin_pct(Decimal(m["buy_price"]), Decimal(m["sell_price"]), broker, tax))}</td>'
            f'<td class="num">{m["s2b_trades"]} / {m["bfs_trades"]}</td><td class="num">{m["s2b_volume"]:,} / {m["bfs_volume"]:,}</td>'
            f'<td class="num">{m["buy_change_7d"]}% / {m["sell_change_7d"]}%</td></tr>' for m in scans)
        parts.append(f"""<div class="card"><h2>Market scans</h2><p class="muted small">Every scan kept, newest first, so you
can see how the market moved.</p><div class="scroll"><table><thead><tr><th>Scanned (UTC)</th><th class="num">Top buy</th>
<th class="num">Top sell</th><th class="num">Margin after fees</th><th class="num">Trades a day<br>into buys / from sells</th>
<th class="num">Units a day<br>into buys / from sells</th><th class="num">7-day move<br>buy / sell</th></tr></thead>
<tbody>{rows}</tbody></table></div></div>""")
    if len(parts) == 1:
        parts.append('<div class="card">Nothing recorded for this item yet.</div>')
    return "".join(parts)


def _data_page(game: str, ledger: Ledger, done: str) -> str:
    cov = ledger.coverage(game)
    checked = set(filter(None, ledger.setting("checked_gaps").split("|")))
    backups = ledger.backups()
    mirror = ledger.setting("mirror_folder")
    parts = ['<h1>Your data</h1>']
    if done:
        parts.append(f'<div class="note ok">{escape(done)}</div>')

    # Coverage
    open_gaps = [g for g in cov["gaps"] if f'{g["after"]}~{g["before"]}' not in checked]
    gap_rows = "".join(
        f'<tr><td>between {g["after"]} and {g["before"]}</td><td>No screenshot shows a row from both sides, so a trade '
        f'could be missing. Take one screenshot that shows trades just before and just after. If this is where one '
        f'page of 100 ends in the game, it is fine.</td><td><form method="post" action="/data/gap-checked">'
        f'<input type="hidden" name="after" value="{g["after"]}"><input type="hidden" name="before" value="{g["before"]}">'
        f'<button class="link">checked, nothing missing</button></form></td></tr>' for g in open_gaps)
    cut_rows = "".join(
        f'<tr><td>{_cell(c["record"]["time"])}</td><td>{escape(c["record"]["item"])}, {c["record"]["side"]} '
        f'{c["record"]["quantity"]:,} for {_money(c["record"]["total"])}</td><td class="muted">Cut off at the edge of '
        f'{escape(c["screenshot"])}. Take a screenshot where this row is whole.</td></tr>' for c in cov["cut_off"])
    status = ('<div class="note ok">No holes found in your trade history.</div>' if not open_gaps and not cov["cut_off"]
              else "")
    parts.append(f"""<div class="card"><h2>How complete your trade history is</h2>
<p>{cov["fills"]:,} trades from {cov["pages"]} screenshots, from {cov["first"] or "-"} to {cov["last"] or "-"} (EVE time).</p>
{status}{f'<table><tbody>{gap_rows}{cut_rows}</tbody></table>' if gap_rows or cut_rows else ""}
<p class="muted small">Older trades are worth adding: they give items sold early in this history a real cost, and every
past winner stays on Your items for good. In EVE, the trade history window pages through 100 trades at a time; the
footer says how many there are in total ("Showing 1-100 of ...").</p></div>""")

    # Fees
    rules = ledger.fee_rules(game)
    yours = any(f["yours"] for f in rules)
    fee_rows = "".join(f'<tr><td>from {f["since"]}</td><td class="num">{f["broker_fee_pct"]}%</td>'
                       f'<td class="num">{f["sales_tax_pct"]}%</td><td class="muted">{"yours" if f["yours"] else "placeholder"}'
                       f'</td></tr>' for f in rules)
    parts.append(f"""<div class="card" id="fees"><h2>Fees</h2>
{"" if yours else '<div class="note">These are placeholders, not your real fees. Every profit and margin uses them.</div>'}
<table><thead><tr><th>Rates</th><th class="num">Broker fee</th><th class="num">Sales tax</th><th></th></tr></thead>
<tbody>{fee_rows}</tbody></table>
<p class="muted small">Where to find yours in EVE: open the sell window for any item at your station. It shows the broker
fee and sales tax as percentages. They drop as you train Accounting and Broker Relations, so add a new line with
the date whenever they change: older trades keep the old rates.</p>
<form method="post" action="/data/fees" style="display:flex;gap:8px;flex-wrap:wrap;align-items:end">
<input type="hidden" name="game" value="{escape(game)}">
<label>From<br><input type="date" name="since" value="{escape(cov["first"][:10] if cov["first"] else datetime.now().strftime("%Y-%m-%d"))}" required></label>
<label>Broker fee %<br><input type="text" name="broker" size="6" placeholder="1.5" required></label>
<label>Sales tax %<br><input type="text" name="tax" size="6" placeholder="3.37" required></label>
<button class="primary">Save fees</button></form></div>""")

    # Safety
    newest = f"{_ago(backups[-1])} ({backups[-1].name})" if backups else "none yet"
    parts.append(f"""<div class="card"><h2>Keeping your data safe</h2>
<p>Everything lives in <code>{escape(str(ledger.dir.resolve()))}</code>:</p>
<ul><li><b>log.jsonl</b>: every screenshot, accept, reject and setting, one line each, only ever added to. With the
images and readings it rebuilds everything.</li>
<li><b>images</b> and <b>raw</b>: every screenshot and what was read from it.</li>
<li><b>backups</b>: a copy of the database each time something changes. {len(backups)} kept, newest {newest}.</li></ul>
<form method="post" action="/data/backup" style="display:inline"><button>Back up now</button></form>
<a href="/export.zip" style="margin-left:12px">Download everything as spreadsheets (CSV)</a>
<h3 style="margin-top:18px">A second copy outside this folder</h3>
<p class="muted">If this computer breaks, a copy in OneDrive, Google Drive or on a USB stick saves you. Paste the path
of a folder there; after every change the tracker copies the log, readings, screenshots, newest backup and spreadsheets
into a <code>WealthTracker-data</code> folder inside it.</p>
{f'<div class="note bad">{escape(ledger.last_mirror_error)}</div>' if ledger.last_mirror_error else ""}
<form method="post" action="/data/mirror" style="display:flex;gap:8px;flex-wrap:wrap">
<input type="text" name="folder" size="60" value="{escape(mirror)}" placeholder="C:\\Users\\you\\OneDrive">
<button class="primary">Save</button></form>
{'<p class="note ok">Copying to ' + escape(mirror) + ' after every change.</p>' if mirror else
 '<p class="note">No second copy yet.</p>'}
<p class="muted small">Downloaded a new version of the tracker? Copy this whole data folder into the new version's
folder, or start it with <code>python -m tracker serve --data "{escape(str(ledger.dir.resolve()))}"</code>.</p></div>""")
    return "".join(parts)
