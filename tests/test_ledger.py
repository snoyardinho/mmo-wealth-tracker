"""Ledger and review app, using the sample screenshots and their saved readings. No API calls."""

from __future__ import annotations

import copy
import io
import json
import sqlite3
import zipfile
from datetime import datetime
from decimal import Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tracker.ledger import Ledger
from tracker.web import create_app

SAMPLES = Path(__file__).resolve().parent.parent / "samples" / "eve"
HISTORY = [SAMPLES / f"history-0{i}.png" for i in range(1, 7)]


def _add(ledger: Ledger, image: Path, captured_at: str | None = None, data: bytes | None = None) -> str:
    h, _ = ledger.add_screenshot("eve", data or image.read_bytes(), image.name, captured_at)
    reading = json.loads(image.with_name(image.stem + ".raw.json").read_text())
    ledger.save_reading(h, reading["screen"], reading["raw"])
    return h


@pytest.fixture
def ledger(tmp_path):
    return Ledger(tmp_path / "data")


def test_six_pages_in_any_order_give_each_trade_once(ledger):
    for image in [HISTORY[i] for i in (3, 0, 5, 1, 4, 2)]:
        ledger.accept(_add(ledger, image))
    # 201 rows on the pages, 4 of them shown twice where pages overlap.
    assert ledger.stats()["fills"] == 197


def test_uploading_again_adds_nothing(ledger):
    hashes = [_add(ledger, image) for image in HISTORY]
    for h in hashes:
        ledger.accept(h)
    for image in HISTORY:
        h, new = ledger.add_screenshot("eve", image.read_bytes(), image.name)
        assert not new
        assert ledger.accept(h) == 0
    assert ledger.stats()["fills"] == 197
    assert len(ledger.screenshots()) == 6


def test_a_new_screenshot_of_the_same_page_adds_nothing(ledger):
    ledger.accept(_add(ledger, HISTORY[3]))
    # Same rows, different image bytes (as if re-captured): every row is already known.
    h = _add(ledger, HISTORY[3], data=HISTORY[3].read_bytes() + b"\x00")
    view = ledger.preview(h)
    assert view["counts"] == {"already in ledger": 42}
    assert view["flag_count"] == 0
    assert ledger.accept(h) == 0


def test_identical_real_fills_are_both_kept(ledger):
    ledger.accept(_add(ledger, HISTORY[3]))
    twins = [f for f in ledger.fills("eve")
             if f["time"] == "2026-11-17 11:36" and f["item"] == "Core Scanner Probe I"]
    assert len(twins) == 2


def test_overlapping_page_marks_shared_rows_only(ledger):
    ledger.accept(_add(ledger, HISTORY[1]))
    view = ledger.preview(_add(ledger, HISTORY[2]))
    statuses = [r["status"] for r in view["rows"]]
    assert statuses[:2] == ["already in ledger"] * 2 and set(statuses[2:]) == {"new"}


def test_cut_off_row_is_not_added(ledger):
    h = _add(ledger, HISTORY[3])
    view = ledger.preview(h)
    assert len(view["partial"]) == 1
    assert ledger.accept(h) == 42


def test_unit_price_and_side_are_stored(ledger):
    ledger.accept(_add(ledger, HISTORY[0]))
    row = next(f for f in ledger.fills("eve") if f["quantity"] == 1280)
    assert (row["side"], row["total"], row["unit_price"]) == ("sell", "527488", "412.1")


def test_rejected_screenshot_adds_nothing(ledger):
    h = _add(ledger, HISTORY[0])
    ledger.reject(h)
    assert ledger.screenshot(h)["status"] == "rejected"
    assert ledger.stats()["fills"] == 0


def test_orders_snapshots_show_modifies(ledger, tmp_path):
    first = _add(ledger, SAMPLES / "orders-01.png", captured_at="2026-11-23 10:00:00")
    assert ledger.preview(first)["changes"]["previous"] is None
    assert ledger.accept(first) == 19

    # A later snapshot: one buy order repriced, one sell order gone, one new order.
    reading = json.loads((SAMPLES / "orders-01.raw.json").read_text())
    later = copy.deepcopy(reading)
    selling, buying = later["raw"]["sections"]
    buying["rows"][0]["price"] = "205.90 ISK"            # Scourge Precision Heavy Missile
    selling["rows"].pop(0)                               # Berserker I 30/30 filled
    buying["rows"].append({**buying["rows"][1], "type": "Hawk", "quantity": "1/1", "price": "21,000,000.00 ISK"})
    image = tmp_path / "orders-02.png"
    image.write_bytes((SAMPLES / "orders-01.png").read_bytes() + b"later")
    h, _ = ledger.add_screenshot("eve", image.read_bytes(), image.name, "2026-11-23 18:00:00")
    ledger.save_reading(h, later["screen"], later["raw"])

    changes = ledger.preview(h)["changes"]
    assert changes["previous"] == "2026-11-23 10:00:00"
    assert [(m["record"]["item"], str(m["old_price"]), str(m["record"]["price"])) for m in changes["modified"]] == [
        ("Scourge Precision Heavy Missile", "204.8", "205.90")]
    assert [r["item"] for r in changes["new"]] == ["Hawk"]
    assert [g["item"] for g in changes["gone"]] == ["Berserker I"]


def test_unknown_image_type_is_refused(ledger):
    with pytest.raises(ValueError):
        ledger.add_screenshot("eve", b"hello", "notes.txt")


def test_web_upload_review_accept(tmp_path):
    client = TestClient(create_app(tmp_path / "data"))
    image = HISTORY[5]
    r = client.post("/upload", data={"game": "eve", "captured_at": ""},
                    files=[("files", (image.name, image.read_bytes(), "image/png"))])
    assert r.status_code == 200 and "Waiting for Claude: 1" in r.text

    ledger = Ledger(tmp_path / "data")
    h = ledger.screenshots()[0]["hash"]
    page = client.get(f"/review/{h}")
    assert "Not read yet" in page.text and str(ledger.raw_path(h)) in page.text

    reading = json.loads(image.with_name(image.stem + ".raw.json").read_text())
    ledger.save_reading(h, reading["screen"], reading["raw"])
    page = client.get(f"/review/{h}")
    assert "14 new" in page.text and "Accept 14 rows" in page.text
    assert client.get(f"/image/{h}").status_code == 200

    page = client.post(f"/review/{h}/accept")
    assert "14 rows added" in page.text
    assert "Curator II" in client.get("/ledger").text
    # Uploading the same file again is a no-op.
    client.post("/upload", data={"game": "eve"}, files=[("files", (image.name, image.read_bytes(), "image/png"))])
    assert len(Ledger(tmp_path / "data").screenshots()) == 1


def test_reading_dropped_into_raw_folder_is_picked_up(ledger):
    h, _ = ledger.add_screenshot("eve", HISTORY[0].read_bytes(), HISTORY[0].name)
    assert ledger.screenshot(h)["status"] == "waiting"
    reading = json.loads(HISTORY[0].with_name("history-01.raw.json").read_text())
    ledger.raw_path(h).write_text(json.dumps({"screen": reading["screen"], "raw": reading["raw"]}))
    assert [s["status"] for s in ledger.screenshots()] == ["read"]


def test_ranking_keeps_profitable_items_and_hides_personal_trades(ledger):
    from tracker.rank import rank
    for image in HISTORY:
        ledger.accept(_add(ledger, image))
    ledger.accept(_add(ledger, SAMPLES / "orders-01.png", captured_at="2026-11-23 04:13:47"))
    ledger.set_ignored("eve", "Hawk", True)
    r = rank(ledger, "eve")
    by_item = {it.item: it for it in r["items"]}
    ogre = by_item["Ogre I"]
    assert ogre.verdict == "keep" and ogre.margin > 0
    # Scourge Precision Heavy Missile has no buy fills in the window: cost comes from the buy order.
    assert by_item["Scourge Precision Heavy Missile"].buy_price_from == "your buy order"
    assert "Hawk" not in by_item and [it.item for it in r["ignored"]] == ["Hawk"]
    assert r["items"][0].verdict == "keep"


def test_ranking_page(tmp_path):
    client = TestClient(create_app(tmp_path / "data"))
    ledger = Ledger(tmp_path / "data")
    ledger.accept(_add(ledger, HISTORY[0]))
    page = client.get("/find")
    assert page.status_code == 200 and "Which items to focus on" in page.text
    assert client.get("/rank").url.path == "/items"
    client.post("/rank/ignore", data={"game": "eve", "item": "Ogre I", "ignore": "1"})
    assert "Hidden as personal trades" in client.get("/items").text


def test_market_scan_reads_european_numbers_and_fills_in_station(ledger):
    first = _add(ledger, SAMPLES / "market-01.png")
    assert ledger.accept(first) == 33
    second = _add(ledger, SAMPLES / "market-02.png")
    view = ledger.preview(second)
    assert view["assumed_location"] == "Amarr VIII (Oris) - Emperor Family Academy"
    assert ledger.accept(second) == 19
    rows = {m["item"]: m for m in ledger.market("eve")}
    assert len(rows) == 50  # two rows overlap between the screenshots: newest kept once
    kerr = rows["Kerr Sequencer"]
    assert (kerr["buy_price"], kerr["sell_price"], kerr["s2b_volume"], kerr["bfs_trades"]) == ("175.2", "279", 40917, 4)
    assert rows["Hail S"]["buy_change_7d"] == "-9"


def test_ranking_with_market_scans(ledger):
    from tracker.rank import rank
    for image in HISTORY:
        ledger.accept(_add(ledger, image))
    for name in ("market-01", "market-02"):
        ledger.accept(_add(ledger, SAMPLES / f"{name}.png"))
    r = rank(ledger, "eve")
    to_try = [it.item for it in r["to_try"]]
    assert "Tracking Computer II" in to_try and "Cap Recharger II" in to_try
    skipped = {it.item: it.reason for it in r["skipped"]}
    assert "Nobody buys it" in skipped["Solis Mutanite"]
    assert "73%" in skipped["Caldari Navy Mjolnir Heavy Missile"]
    # Reverse-engineered from your trades: a crashed relative of a winner is named as such.
    assert skipped["Caldari Navy Mjolnir Heavy Missile"].startswith("Looks like Mjolnir Fury Heavy Missile")
    assert r["families"][0][0] == "Heavy Missile"
    mine = {it.item: it for it in r["items"]}
    assert mine["Caldari Navy Scourge Heavy Missile"].market is not None


def test_market_versus_your_results_measures_your_share(ledger, tmp_path):
    from tracker.rank import rank
    for image in HISTORY:
        ledger.accept(_add(ledger, image))

    def row(item, buy, sell, s2b, bfs):
        return {"commodity": item, "buy_price": buy, "sell_price": sell, "avg_trades": "50", "avg_isk_traded": "1.000",
                "buy_change_7d": "0,0", "sell_change_7d": "0,0", "s2b_volume": s2b, "s2b_trades": "20",
                "bfs_volume": bfs, "bfs_trades": "20", "partial": False}

    raw = {"sections": [{"name": "Amarr VIII (Oris) - Emperor Family Academy", "rows": [
        row("Ogre I", "60.000,00", "120.000,00", "20", "100"),           # you sold 66 in 6.3 days: ~10/day of 100
        row("Hornet EC-300", "5.500,00", "10.000,00", "20", "70"),       # you sold 45: ~7/day of 70
        row("Nova Rage Rocket", "28,00", "58,00", "2.000", "4.355"),     # you sold 2,731: ~435/day of 4,355
        row("Tracking Computer II", "777.000,00", "1.298.000,00", "12", "71"),
    ]}]}
    image = tmp_path / "scan.png"
    image.write_bytes((SAMPLES / "market-01.png").read_bytes() + b"x")
    h, _ = ledger.add_screenshot("eve", image.read_bytes(), image.name)
    ledger.save_reading(h, "market_scan", raw)
    ledger.accept(h)

    r = rank(ledger, "eve")
    c = r["compare"]
    assert [x["item"] for x in c["rows"]] == ["Hornet EC-300", "Nova Rage Rocket", "Ogre I"]
    assert r["share_measured"] and 0.09 < r["share"] < 0.11
    assert c["correlation"] is not None
    tc = next(it for it in r["to_try"] if it.item == "Tracking Computer II")
    # Estimates use your measured share, not the 20% guess.
    assert abs(float(tc.est_isk_needed) - 777000 * 12 * r["share"]) < 1


def test_accept_all_never_duplicates(tmp_path):
    client = TestClient(create_app(tmp_path / "data"))
    ledger = Ledger(tmp_path / "data")
    for image in HISTORY:
        _add(ledger, image)
    _add(ledger, HISTORY[3], data=HISTORY[3].read_bytes() + b"\x00")   # a re-captured copy of page 4
    page = client.get("/")
    assert "Needs you: 7 ready to accept" in page.text
    page = client.post("/accept-all")
    assert "Accepted 7 screenshots: 197 new rows added." in page.text
    assert ledger.stats()["fills"] == 197
    assert "All caught up" in page.text


def test_lowball_buy_orders_are_not_candidates(ledger, tmp_path):
    from tracker.rank import rank
    raw = {"sections": [{"name": "Amarr VIII (Oris) - Emperor Family Academy", "rows": [
        {"commodity": "Small Memetic Algorithm Bank I", "buy_price": "7,93", "sell_price": "66.790,00", "avg_trades": "40",
         "avg_isk_traded": "3.371.727", "buy_change_7d": "0,0", "sell_change_7d": "-7,2", "s2b_volume": "16",
         "s2b_trades": "12", "bfs_volume": "20", "bfs_trades": "13", "partial": False}]}]}
    h, _ = ledger.add_screenshot("eve", (SAMPLES / "market-01.png").read_bytes() + b"lowball", "scan.png")
    ledger.save_reading(h, "market_scan", raw)
    ledger.accept(h)
    r = rank(ledger, "eve")
    assert not r["to_try"]
    assert "lowball" in r["skipped"][0].reason


# --- profit record, data safety, coverage -------------------------------------------------------------


def _all_history(ledger):
    for image in HISTORY:
        ledger.accept(_add(ledger, image))
    ledger.accept(_add(ledger, SAMPLES / "orders-01.png", captured_at="2026-11-23 04:13:47"))


def test_profit_matches_sales_with_earlier_buys(ledger):
    from tracker.profit import BEFORE, MAKING, UNKNOWN, UNSOLD, item_profits
    _all_history(ledger)
    ledger.set_fees("eve", "2020-01-01", Decimal("2"), Decimal("4"))
    p = item_profits(ledger, "eve")
    ae = p["items"]["AE-K Compact Drone Damage Amplifier"]
    # Every sale had an earlier buy: nothing estimated, and the sums tie out by hand.
    assert ae.estimated_units == 0 and ae.matched_units == ae.sold == 13
    fills = ledger.db.execute("SELECT side, quantity, total FROM fills WHERE item = ? ORDER BY time, side", (ae.item,)).fetchall()
    lots = []
    for f in fills:
        if f["side"] == "buy":
            lots += [Decimal(f["total"]) / f["quantity"] * Decimal("1.02")] * f["quantity"]
    income = sum(Decimal(f["total"]) for f in fills if f["side"] == "sell") * Decimal("0.94")
    assert abs(ae.profit - (income - sum(lots[:13]))) < Decimal("0.01")
    assert ae.stock == ae.bought - 13
    # Sold before any buy in the history: cost comes from the buy order and is marked estimated.
    scourge = p["items"]["Scourge Precision Heavy Missile"]
    assert scourge.profit == 0 and scourge.est_profit > 0 and scourge.estimated_units == scourge.sold
    # No buy anywhere: cost unknown, and it adds nothing to profit.
    nova = p["items"]["Nova Precision Heavy Missile"]
    assert nova.status == UNKNOWN and nova.total == 0
    assert p["items"]["Berserker I"].status == UNSOLD
    assert scourge.status in (MAKING, BEFORE)
    assert abs(p["total"] - sum(it.total for it in p["items"].values())) < Decimal("0.01")


def test_old_trades_keep_old_fees(ledger):
    from tracker.profit import item_profits
    _all_history(ledger)
    ledger.set_fees("eve", "2020-01-01", Decimal("3"), Decimal("7.5"))
    before = item_profits(ledger, "eve")["total"]
    ledger.set_fees("eve", "2026-11-18", Decimal("1"), Decimal("2"))   # cheaper from the 18th on
    after = item_profits(ledger, "eve")
    assert after["total"] > before
    assert ledger.fees_at("eve", "2026-11-17") == (Decimal("0.03"), Decimal("0.075"))
    assert ledger.fees_at("eve", "2026-11-19") == (Decimal("0.01"), Decimal("0.02"))


def test_items_and_item_pages(tmp_path):
    client = TestClient(create_app(tmp_path / "data"))
    ledger = Ledger(tmp_path / "data")
    _all_history(ledger)
    page = client.get("/items")
    assert page.status_code == 200 and "Making profit" in page.text and "Sold, but the cost is unknown" in page.text
    assert "Fees are placeholders" in page.text
    page = client.get("/item", params={"name": "Ogre I"})
    assert page.status_code == 200 and "Sales" in page.text and "Buys" in page.text
    assert client.get("/find").status_code == 200
    assert client.get("/ledger", params={"item": "ogre"}).text.count("<tr><td>2026") == 8


def test_capture_time_comes_from_the_file_name(ledger):
    from tracker.ledger import time_from_filename
    local = datetime(2026, 11, 23, 4, 13, 47).astimezone()
    want = local.astimezone(__import__("datetime").timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    assert time_from_filename("Screenshot 2026-11-23 041347.png") == want
    assert time_from_filename("2026-11-23_04-13-47.png") == want
    assert time_from_filename("orders-01.png") is None
    h, _ = ledger.add_screenshot("eve", (SAMPLES / "orders-01.png").read_bytes(), "Screenshot 2026-11-23 041347.png")
    assert ledger.screenshot(h)["captured_at"] == want


def test_old_upload_times_are_corrected_on_start(tmp_path):
    ledger = Ledger(tmp_path / "data")
    h = _add(ledger, SAMPLES / "orders-01.png")
    ledger.accept(h)
    up = ledger.screenshot(h)["uploaded_at"]
    with ledger.db:   # what older versions stored: the upload time, under a stamped file name
        ledger.db.execute("UPDATE screenshots SET filename = 'Screenshot 2026-11-23 041347.png', captured_at = ? "
                          "WHERE hash = ?", (up, h))
        ledger.db.execute("UPDATE order_snapshots SET captured_at = ?", (up,))
    again = Ledger(tmp_path / "data")
    fixed = again.screenshot(h)["captured_at"]
    assert fixed != up and fixed.startswith("2026-11-23")
    assert {r[0] for r in again.db.execute("SELECT captured_at FROM order_snapshots")} == {fixed}


def test_log_rebuilds_the_whole_ledger(tmp_path):
    from tracker.ledger import rebuild
    from tracker.profit import item_profits
    ledger = Ledger(tmp_path / "data")
    _all_history(ledger)
    ledger.accept(_add(ledger, SAMPLES / "market-01.png"))
    ledger.accept(_add(ledger, SAMPLES / "market-02.png"))
    ledger.set_ignored("eve", "Hawk", True)
    ledger.set_fees("eve", "2026-01-01", Decimal("1.5"), Decimal("3.37"))
    ledger.reject(_add(ledger, HISTORY[0], data=HISTORY[0].read_bytes() + b"copy"))
    counts = rebuild(tmp_path / "data", tmp_path / "rebuilt")
    again = Ledger(tmp_path / "rebuilt")
    for table in ("fills", "order_snapshots", "market_scans", "ignored_items", "fee_history"):
        cols = {"fills": "time, item, side, quantity, total, location", "order_snapshots": "captured_at, item, side, price",
                "market_scans": "captured_at, item, buy_price, location", "ignored_items": "item",
                "fee_history": "since, broker_fee_pct"}[table]
        q = f"SELECT {cols} FROM {table} ORDER BY {cols}"
        assert ledger.db.execute(q).fetchall() == again.db.execute(q).fetchall(), table
    assert counts["fills"] == 197
    assert item_profits(again, "eve")["total"] == item_profits(ledger, "eve")["total"]


def test_log_is_started_from_an_existing_database(tmp_path):
    ledger = Ledger(tmp_path / "data")
    _all_history(ledger)
    ledger.log_path.unlink()            # a database from before the log existed
    Ledger(tmp_path / "data")
    events = [json.loads(x)["event"] for x in (tmp_path / "data" / "log.jsonl").read_text().splitlines()]
    assert events.count("upload") == 7 and events.count("accept") == 7


def test_backups_and_extra_copy(tmp_path):
    ledger = Ledger(tmp_path / "data")
    _all_history(ledger)
    first = ledger.backup()
    assert first and first.exists()
    copy = sqlite3.connect(first)
    assert copy.execute("SELECT COUNT(*) FROM fills").fetchone()[0] == 197
    copy.close()
    (tmp_path / "cloud").mkdir()
    ledger.set_setting("mirror_folder", str(tmp_path / "cloud"))
    ledger.backup()
    out = tmp_path / "cloud" / "WealthTracker-data"
    assert (out / "log.jsonl").exists() and (out / "ledger.sqlite").exists() and (out / "export.zip").exists()
    assert len(list((out / "raw").glob("*.json"))) == 7
    with zipfile.ZipFile(io.BytesIO(ledger.export_zip())) as z:
        trades = z.read("trades.csv").decode().splitlines()
    assert len(trades) == 198 and trades[0].startswith("game,time,item")


def test_old_backups_are_thinned_but_each_day_is_kept(tmp_path):
    ledger = Ledger(tmp_path / "data")
    folder = tmp_path / "data" / "backups"
    folder.mkdir()
    for day in range(1, 11):
        for n in range(5):
            (folder / f"ledger-202611{day:02d}-0{n}0000.sqlite").write_bytes(b"x")
    ledger._prune_backups(keep_newest=20)
    names = [p.name for p in ledger.backups()]
    assert len(names) == 20 + 6                      # newest 20 cover 4 days, plus the last of each of 6 older days
    assert "ledger-20261101-040000.sqlite" in names and "ledger-20261101-030000.sqlite" not in names


def test_coverage_finds_holes_in_the_history(ledger):
    _all_history(ledger)
    cov = ledger.coverage("eve")
    assert cov["first"] == "2026-11-16 19:38" and cov["last"] == "2026-11-23 02:08"
    holes = {(g["after"], g["before"]) for g in cov["gaps"]}
    # Page 4 ends with a row cut in half at 04:14; page 5 starts at 04:05: nothing shows what lies between.
    assert ("2026-11-17 04:05", "2026-11-17 04:20") in holes
    assert [c["record"]["item"] for c in cov["cut_off"]] == ["Core Scanner Probe I"]


def test_data_page_fees_and_export(tmp_path):
    client = TestClient(create_app(tmp_path / "data"))
    ledger = Ledger(tmp_path / "data")
    _all_history(ledger)
    page = client.get("/data")
    assert "How complete your trade history is" in page.text and "Core Scanner Probe I" in page.text
    page = client.post("/data/fees", data={"game": "eve", "since": "2026-01-01", "broker": "1,5", "tax": "3.37"})
    assert "broker 1.5%" in page.text
    assert Ledger(tmp_path / "data").fees_at("eve") == (Decimal("0.015"), Decimal("0.0337"))
    page = client.post("/data/gap-checked", data={"after": "2026-11-17 14:48", "before": "2026-11-17 14:49"})
    assert "between 2026-11-17 14:48" not in page.text
    r = client.get("/export.zip")
    assert r.status_code == 200 and r.content[:2] == b"PK"
    assert client.post("/data/mirror", data={"folder": str(tmp_path / "nope")}).text.count("Folder not found") == 1
