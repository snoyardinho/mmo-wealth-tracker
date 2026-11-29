"""Ledger and review app, using the sample screenshots and their saved readings. No API calls."""

from __future__ import annotations

import copy
import json
from datetime import datetime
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
    page = client.get("/rank")
    assert page.status_code == 200 and "Which items to focus on" in page.text
    client.post("/rank/ignore", data={"game": "eve", "item": "Ogre I", "ignore": "1"})
    assert "Hidden as personal trades" in client.get("/rank").text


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
