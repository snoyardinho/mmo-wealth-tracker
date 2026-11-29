"""Local web app: upload screenshots, review what was read, accept into the ledger.

    python -m tracker serve        # then open http://127.0.0.1:8000
"""

from __future__ import annotations

import os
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
:root { --bg:#f7f7f5; --card:#fff; --ink:#1d1d1b; --quiet:#6b6b66; --line:#e3e2dd;
        --accent:#2f6fde; --good:#1f8a4c; --warn:#b26a00; --bad:#c23a3a; }
@media (prefers-color-scheme: dark) { :root { --bg:#161615; --card:#1f1f1d; --ink:#ecebe7;
        --quiet:#a3a29c; --line:#34332f; --accent:#6d9cf0; --good:#4cbb7a; --warn:#e0a040; --bad:#ec6b6b; } }
* { box-sizing: border-box; }
a { color:var(--accent); }
body { margin:0; font:15px/1.45 system-ui, sans-serif; background:var(--bg); color:var(--ink); }
header { padding:14px 24px; border-bottom:1px solid var(--line); display:flex; gap:20px; align-items:baseline; }
header a { color:var(--ink); text-decoration:none; font-weight:600; }
header nav a { font-weight:400; color:var(--quiet); margin-right:14px; }
main { padding:20px 24px; max-width:1400px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:16px; margin-bottom:16px; }
table { border-collapse:collapse; width:100%; font-size:13px; }
th, td { text-align:left; padding:5px 8px; border-bottom:1px solid var(--line); vertical-align:top; }
th { color:var(--quiet); font-weight:500; }
td.num { text-align:right; font-variant-numeric: tabular-nums; white-space:nowrap; }
td:first-child { white-space:nowrap; }
.pill { display:inline-block; padding:1px 8px; border-radius:10px; font-size:12px; border:1px solid var(--line); }
.keep { color:var(--good); border-color:var(--good); } .watch { color:var(--warn); border-color:var(--warn); } .drop { color:var(--bad); border-color:var(--bad); }
button.link { border:none; background:none; padding:0; color:var(--quiet); text-decoration:underline; font-size:12px; }
.new { color:var(--good); } .already { color:var(--quiet); } .flag { color:var(--warn); } .bad { color:var(--bad); }
tr.flagged td { background: color-mix(in srgb, var(--warn) 12%, transparent); }
tr.dup td { color:var(--quiet); }
.split { display:grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap:16px; align-items:start; }
.split img { width:100%; border-radius:6px; border:1px solid var(--line); }
button { font:inherit; padding:7px 14px; border-radius:6px; border:1px solid var(--line); background:var(--card);
         color:var(--ink); cursor:pointer; }
button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
.muted { color:var(--quiet); }
code { font-size:12px; }
@media (max-width: 800px) { .split { grid-template-columns: 1fr; } main { padding:16px; } }
"""


def page(title: str, body: str) -> HTMLResponse:
    return HTMLResponse(f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>{escape(title)}</title>
<style>{STYLE}</style></head><body><header><a href="/">Wealth tracker</a>
<nav><a href="/">Screenshots</a><a href="/rank">Ranking</a><a href="/ledger">Ledger</a></nav></header><main>{body}</main></body></html>""")


def create_app(data_dir: Path) -> FastAPI:
    ledger = Ledger(data_dir)
    app = FastAPI()
    games = sorted(p.stem for p in ADAPTER_DIR.glob("*.yaml"))
    api_ready = bool(os.environ.get("ANTHROPIC_API_KEY"))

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
            return escape(shot["screen"] or ledger.reading_screen(shot["hash"]) or "")

        parts = []
        if done:
            parts.append(f'<div class="card new">{escape(done)}</div>')
        if ready:
            rows = "".join(f'<tr><td>{link(x)}</td><td>{x["game"]}</td><td>{kind(x)}</td>'
                           f'<td class="muted">open to check the rows, then Accept or Reject</td></tr>' for x in ready)
            parts.append(f"""<div class="card"><h3 style="margin-top:0">Needs you: {len(ready)} ready to accept</h3>
<p class="muted">Accepting is always safe: rows already in the ledger are skipped, so overlapping or repeated
screenshots never make duplicates. Open one to check it against the image, or accept them all at once.</p>
<form method="post" action="/accept-all"><button class="primary">Accept all {len(ready)}</button></form>
<table><tr><th>Screenshot</th><th>Game</th><th>Screen</th><th>What to do</th></tr>{rows}</table></div>""")
        if waiting:
            rows = "".join(f'<tr><td>{link(x)}</td><td>{x["game"]}</td><td class="muted">uploaded {x["uploaded_at"]}</td></tr>'
                           for x in waiting)
            parts.append(f"""<div class="card"><h3 style="margin-top:0">Waiting for Claude: {len(waiting)}</h3>
<p class="muted">Tell Claude in your project thread that there are new screenshots. Once they are read they move
up to "Needs you". If one is a mistake, open it and reject it.</p><table>{rows}</table></div>""")
        if not ready and not waiting:
            parts.append('<div class="card">All caught up: nothing needs you.</div>')
        if finished:
            rows = "".join(
                f'<tr><td>{link(x)}</td><td>{x["game"]}</td><td>{kind(x)}</td><td>'
                + (f'<span class="pill already">accepted, {x["rows_added"]} new rows</span>' if x["status"] == "accepted"
                   else '<span class="pill bad">rejected</span>') + '</td></tr>' for x in finished)
            parts.append(f'<details class="card"><summary>Done: {len(finished)} screenshots</summary>'
                         f'<table><tr><th>Screenshot</th><th>Game</th><th>Screen</th><th>Result</th></tr>{rows}</table></details>')

        return page("Wealth tracker", f"""
<div class="card"><p style="margin-top:0"><b>{s['fills']} trades</b> in the ledger.</p>
<form action="/upload" method="post" enctype="multipart/form-data">
<p><input type="file" name="files" multiple accept="image/png,image/jpeg,image/webp" required></p>
<p><label>Game <select name="game">{options}</select></label>
&nbsp; <label>Taken at (for order screens) <input type="datetime-local" name="captured_at"></label></p>
<button class="primary">Upload</button></form>
<p class="muted">The same image uploaded twice is stored once.</p></div>
{"".join(parts)}""")

    @app.post("/accept-all")
    def accept_all():
        added, count = 0, 0
        for shot in sorted(ledger.screenshots("read"), key=lambda x: x["filename"]):
            added += ledger.accept(shot["hash"])
            count += 1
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
            return page(shot["filename"], f"""<div class="split"><div>{img}</div><div class="card">
<h2 style="margin-top:0">Not read yet</h2>
<p>Ask Claude in your project thread to read it. The reading is saved as
<code>{escape(str(ledger.raw_path(h)))}</code>, then this page shows every row for review.</p>{read_button}
<form method="post" action="/review/{h}/reject"><button>Reject: not needed</button></form></div></div>""")
        return page(shot["filename"], f'<div class="split"><div>{img}</div><div>{_review_panel(h, view)}</div></div>')

    @app.post("/review/{h}/read")
    def read(h: str):
        ledger.read_with_api(h)
        return RedirectResponse(f"/review/{h}", status_code=303)

    @app.post("/review/{h}/accept")
    def accept(h: str):
        ledger.accept(h)
        return RedirectResponse(f"/review/{h}", status_code=303)

    @app.post("/review/{h}/reject")
    def reject(h: str):
        ledger.reject(h)
        return RedirectResponse("/", status_code=303)

    @app.get("/rank", response_class=HTMLResponse)
    def rank_page(game: str = "eve"):
        from .rank import rank
        return page("Ranking", _rank_page(game, rank(ledger, game)))

    @app.post("/rank/ignore")
    def ignore(game: str = Form(...), item: str = Form(...), ignore: str = Form("1")):
        ledger.set_ignored(game, item, ignore == "1")
        return RedirectResponse(f"/rank?game={game}", status_code=303)

    @app.get("/ledger", response_class=HTMLResponse)
    def ledger_page(game: str = "eve"):
        rows = "".join(
            f'<tr><td>{f["time"]}</td><td>{escape(f["item"])}</td><td>{f["side"]}</td>'
            f'<td class="num">{f["quantity"]:,}</td><td class="num">{_money(f["total"])}</td>'
            f'<td class="num">{_money(f["unit_price"])}</td><td>{escape(f["location"])}</td></tr>'
            for f in ledger.fills(game))
        return page("Ledger", f"""<div class="card"><h2 style="margin-top:0">Trades ({game})</h2>
<table><tr><th>Time</th><th>Item</th><th>Side</th><th>Qty</th><th>Total</th><th>Unit price</th><th>Location</th></tr>
{rows}</table></div>""")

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
        return (f'<form method="post" action="/rank/ignore" style="display:inline">'
                f'<input type="hidden" name="game" value="{escape(game)}"><input type="hidden" name="item" value="{escape(item)}">'
                f'<input type="hidden" name="ignore" value="{"1" if on else "0"}">'
                f'<button class="link">{"personal, hide" if on else "show again"}</button></form>')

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
            f'<tr><td><span class="pill {it.verdict.split()[0]}">{it.verdict}</span></td><td>{escape(it.item)}</td>'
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
    return f"""<div class="card"><h2 style="margin-top:0">Which items to focus on ({escape(game)})</h2>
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
<div class="card"><h3 style="margin-top:0">Your items</h3><table><tr><th>Verdict</th><th>Item</th><th>Margin</th>
<th>Profit/day</th><th>ISK tied up</th><th>Weekly return</th><th>Price changes/wk</th><th>Market now</th><th>Why</th></tr>
{"".join(mine)}</table></div>
{unknown_block}{hidden}"""
