"""The ledger: every accepted screenshot and the rows it added, in one SQLite file.

Flow for each screenshot: upload (stored by image hash, so the same image is never added
twice) -> read (a .raw.json from Claude in chat, or the API) -> preview (rows marked new,
already in the ledger, or flagged) -> accept or reject. Nothing reaches the ledger tables
without an accept.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from collections import Counter
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any

from .adapter import Adapter, load_adapter
from .checks import run_checks
from .normalize import normalize

SCHEMA = """
CREATE TABLE IF NOT EXISTS screenshots (
    hash TEXT PRIMARY KEY,
    game TEXT NOT NULL,
    filename TEXT NOT NULL,
    screen TEXT,
    status TEXT NOT NULL,            -- waiting | read | accepted | rejected
    uploaded_at TEXT NOT NULL,
    captured_at TEXT NOT NULL,       -- when the screen was shown in game; orders need it
    decided_at TEXT,
    rows_added INTEGER
);
CREATE TABLE IF NOT EXISTS fills (
    id INTEGER PRIMARY KEY,
    game TEXT NOT NULL,
    time TEXT NOT NULL,
    item TEXT NOT NULL,
    side TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    total TEXT NOT NULL,
    unit_price TEXT NOT NULL,
    location TEXT NOT NULL,
    screenshot TEXT NOT NULL REFERENCES screenshots(hash),
    row INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fills_key ON fills (game, time, item, side, quantity, total, location);
CREATE TABLE IF NOT EXISTS order_snapshots (
    id INTEGER PRIMARY KEY,
    game TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    item TEXT NOT NULL,
    side TEXT NOT NULL,
    location TEXT NOT NULL,
    price TEXT NOT NULL,
    remaining_quantity INTEGER NOT NULL,
    original_quantity INTEGER NOT NULL,
    expires_in TEXT,
    screenshot TEXT NOT NULL REFERENCES screenshots(hash)
);
CREATE TABLE IF NOT EXISTS market_scans (     -- market-wide numbers for a station, from a site like Adam4EVE
    id INTEGER PRIMARY KEY,
    game TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    location TEXT NOT NULL,
    item TEXT NOT NULL,
    buy_price TEXT NOT NULL,
    sell_price TEXT NOT NULL,
    avg_trades INTEGER,
    avg_isk_traded TEXT,
    buy_change_7d TEXT,
    sell_change_7d TEXT,
    s2b_volume INTEGER,             -- units sold into buy orders: what fills your buys
    s2b_trades INTEGER,
    bfs_volume INTEGER,             -- units bought from sell orders: what fills your sells
    bfs_trades INTEGER,
    screenshot TEXT NOT NULL REFERENCES screenshots(hash)
);
CREATE TABLE IF NOT EXISTS ignored_items (   -- personal trades (e.g. selling your own ships) kept out of the ranking
    game TEXT NOT NULL,
    item TEXT NOT NULL,
    PRIMARY KEY (game, item)
);
"""

FILL_KEY = ("time", "item", "side", "quantity", "total", "location")
ORDER_KEY = ("item", "side", "location", "original_quantity")
MARKET_FIELDS = ("location", "item", "buy_price", "sell_price", "avg_trades", "avg_isk_traded", "buy_change_7d",
                 "sell_change_7d", "s2b_volume", "s2b_trades", "bfs_volume", "bfs_trades")
IMAGE_TYPES = {b"\x89PNG": ".png", b"\xff\xd8\xff": ".jpg", b"RIFF": ".webp"}


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _ext(data: bytes) -> str:
    for magic, ext in IMAGE_TYPES.items():
        if data.startswith(magic):
            return ext
    raise ValueError("not a PNG, JPEG or WebP image")


def _db_value(v: Any) -> Any:
    if isinstance(v, datetime):
        return v.strftime("%Y-%m-%d %H:%M")
    if isinstance(v, Decimal):
        return format(v.normalize(), "f")
    return v


class Ledger:
    def __init__(self, data_dir: Path):
        self.dir = Path(data_dir)
        (self.dir / "images").mkdir(parents=True, exist_ok=True)
        (self.dir / "raw").mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(self.dir / "ledger.sqlite", check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)
        self._adapters: dict[str, Adapter] = {}

    def adapter(self, game: str) -> Adapter:
        if game not in self._adapters:
            self._adapters[game] = load_adapter(game)
        return self._adapters[game]

    # --- screenshots -------------------------------------------------------------------

    def add_screenshot(self, game: str, data: bytes, filename: str,
                       captured_at: str | None = None) -> tuple[str, bool]:
        """Store an uploaded image. Returns (hash, is_new); a repeat upload changes nothing."""
        self.adapter(game)  # unknown game -> error before anything is stored
        h = hashlib.sha256(data).hexdigest()
        if self.screenshot(h):
            return h, False
        path = self.dir / "images" / f"{h}{_ext(data)}"
        path.write_bytes(data)
        status = "read" if self.raw_path(h).exists() else "waiting"
        self.db.execute(
            "INSERT INTO screenshots (hash, game, filename, status, uploaded_at, captured_at) VALUES (?,?,?,?,?,?)",
            (h, game, filename, status, _now(), captured_at or _now()),
        )
        self.db.commit()
        return h, True

    def screenshot(self, h: str) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM screenshots WHERE hash = ?", (h,)).fetchone()

    def screenshots(self, status: str | None = None) -> list[sqlite3.Row]:
        self._pick_up_readings()
        sql = "SELECT * FROM screenshots"
        args: tuple = ()
        if status:
            sql += " WHERE status = ?"
            args = (status,)
        return self.db.execute(sql + " ORDER BY uploaded_at DESC, filename", args).fetchall()

    def _pick_up_readings(self) -> None:
        """A reading saved straight into data/raw/ (for example by Claude in chat) counts as read."""
        waiting = self.db.execute("SELECT hash FROM screenshots WHERE status = 'waiting'").fetchall()
        ready = [(row[0],) for row in waiting if self.raw_path(row[0]).exists()]
        if ready:
            with self.db:
                self.db.executemany("UPDATE screenshots SET status = 'read' WHERE hash = ?", ready)

    def reading_screen(self, h: str) -> str | None:
        """Which screen the saved reading says this is, before it is accepted."""
        try:
            return json.loads(self.raw_path(h).read_text()).get("screen")
        except (OSError, ValueError):
            return None

    def image_path(self, h: str) -> Path:
        return next(self.dir.joinpath("images").glob(f"{h}.*"))

    def raw_path(self, h: str) -> Path:
        return self.dir / "raw" / f"{h}.json"

    def save_reading(self, h: str, screen: str, raw: dict[str, Any]) -> None:
        """Store what was read off the screenshot ({"screen", "raw"}), from chat or the API."""
        shot = self.screenshot(h)
        if shot is None:
            raise KeyError(h)
        self.adapter(shot["game"]).screen(screen)
        self.raw_path(h).write_text(json.dumps({"screen": screen, "raw": raw}, indent=1))
        if shot["status"] == "waiting":
            self.db.execute("UPDATE screenshots SET status = 'read' WHERE hash = ?", (h,))
            self.db.commit()

    def read_with_api(self, h: str, extractor=None) -> None:
        shot = self.screenshot(h)
        if extractor is None:
            from .extract import Extractor
            extractor = Extractor(self.adapter(shot["game"]))
        screen, raw = extractor.extract(self.image_path(h))
        self.save_reading(h, screen.name, raw)

    # --- preview -------------------------------------------------------------------------

    def preview(self, h: str) -> dict[str, Any]:
        """What accepting this screenshot would do, row by row. Changes nothing."""
        shot = self.screenshot(h)
        if shot is None:
            raise KeyError(h)
        if not self.raw_path(h).exists():
            return {"shot": shot, "read": False}
        data = json.loads(self.raw_path(h).read_text())
        adapter = self.adapter(shot["game"])
        screen = adapter.screen(data["screen"])
        result = normalize(screen, data["raw"], source=shot["filename"])
        problems = run_checks(screen, result["records"])
        flagged: dict[tuple, list[str]] = {}
        for p in problems:
            if p["row"]:
                flagged.setdefault((p["row"]["section"], p["row"]["row"]), []).append(p["detail"])
        rows = []
        for r in result["records"]:
            w = r["_where"]
            rows.append({"record": r, "flags": flagged.get((w["section"], w["row"]), []), "status": "new"})
        out: dict[str, Any] = {
            "shot": shot, "read": True, "screen": screen, "rows": rows,
            "partial": result["partial"], "errors": result["errors"],
        }
        if screen.makes == "fill":
            self._mark_known_fills(shot, rows)
        elif screen.makes == "order_snapshot":
            out["changes"] = self.order_changes(shot, [r["record"] for r in rows])
        elif screen.makes == "market_scan":
            # A second screenshot of the same table often has no header line: use the last station scanned.
            fallback = self.db.execute("SELECT location FROM market_scans WHERE game = ? ORDER BY captured_at DESC,"
                                       " id DESC LIMIT 1", (shot["game"],)).fetchone()
            for r in rows:
                if not r["record"].get("location"):
                    if fallback:
                        r["record"]["location"] = fallback[0]
                        out["assumed_location"] = fallback[0]
                    else:
                        r["flags"].append("no station shown: upload the screenshot with the header line first")
        out["counts"] = Counter(r["status"] for r in rows)
        out["flag_count"] = sum(1 for r in rows if r["flags"])
        return out

    def _mark_known_fills(self, shot: sqlite3.Row, rows: list[dict[str, Any]]) -> None:
        """Mark rows the ledger already holds, counting identical rows so real twins survive.

        If the page has a row 3 times and the ledger has it once, the first is 'already in
        ledger' and the other two are new. When the counts differ for a row the ledger
        already has, the row is also flagged, because a page seam may cut through it.
        """
        page_counts = Counter(self._fill_key(r["record"]) for r in rows)
        seen: Counter = Counter()
        for r in rows:
            key = self._fill_key(r["record"])
            known = self._known_fill_count(shot["game"], key, exclude=shot["hash"])
            seen[key] += 1
            if seen[key] <= known:
                r["status"] = "already in ledger"
            if known and known != page_counts[key]:
                r["flags"].append(f"{known} identical row(s) already in the ledger, {page_counts[key]} on this page: "
                                  "check whether they are the same trades")

    @staticmethod
    def _fill_key(record: dict[str, Any]) -> tuple:
        return tuple(_db_value(record[k]) for k in FILL_KEY)

    def _known_fill_count(self, game: str, key: tuple, exclude: str) -> int:
        where = " AND ".join(f"{k} = ?" for k in FILL_KEY)
        return self.db.execute(f"SELECT COUNT(*) FROM fills WHERE game = ? AND {where} AND screenshot != ?",
                               (game, *key, exclude)).fetchone()[0]

    def order_changes(self, shot: sqlite3.Row, records: list[dict[str, Any]]) -> dict[str, Any]:
        """Compare with the newest earlier orders snapshot: modified, new and gone orders."""
        prev_at = self.db.execute(
            "SELECT MAX(captured_at) FROM order_snapshots WHERE game = ? AND captured_at < ? AND screenshot != ?",
            (shot["game"], shot["captured_at"], shot["hash"]),
        ).fetchone()[0]
        if prev_at is None:
            return {"previous": None, "modified": [], "new": [], "gone": []}
        prev = self.db.execute("SELECT * FROM order_snapshots WHERE game = ? AND captured_at = ?",
                               (shot["game"], prev_at)).fetchall()
        before: dict[tuple, list[sqlite3.Row]] = {}
        for p in prev:
            before.setdefault(tuple(p[k] for k in ORDER_KEY), []).append(p)
        modified, new = [], []
        for r in records:
            key = tuple(_db_value(r[k]) for k in ORDER_KEY)
            match = before.get(key)
            if not match:
                new.append(r)
                continue
            p = match.pop(0)
            if Decimal(p["price"]) != r["price"]:
                modified.append({"record": r, "old_price": Decimal(p["price"])})
        gone = [p for rest in before.values() for p in rest]
        return {"previous": prev_at, "modified": modified, "new": new, "gone": gone}

    # --- decisions -------------------------------------------------------------------------

    def accept(self, h: str) -> int:
        """Add the screenshot's new rows to the ledger. Returns how many rows were added."""
        view = self.preview(h)
        if not view["read"]:
            raise ValueError("this screenshot has not been read yet")
        shot = view["shot"]
        if shot["status"] == "accepted":
            return 0
        added = 0
        with self.db:
            for r in view["rows"]:
                rec = r["record"]
                if view["screen"].makes == "fill" and r["status"] == "new":
                    self.db.execute(
                        "INSERT INTO fills (game, time, item, side, quantity, total, unit_price, location, screenshot, row)"
                        " VALUES (?,?,?,?,?,?,?,?,?,?)",
                        (shot["game"], *(_db_value(rec[k]) for k in
                         ("time", "item", "side", "quantity", "total", "unit_price", "location")),
                         h, rec["_where"]["row"]),
                    )
                    added += 1
                elif view["screen"].makes == "order_snapshot":
                    self.db.execute(
                        "INSERT INTO order_snapshots (game, captured_at, item, side, location, price,"
                        " remaining_quantity, original_quantity, expires_in, screenshot) VALUES (?,?,?,?,?,?,?,?,?,?)",
                        (shot["game"], shot["captured_at"], *(_db_value(rec.get(k)) for k in
                         ("item", "side", "location", "price", "remaining_quantity", "original_quantity",
                          "expires_in")), h),
                    )
                    added += 1
                elif view["screen"].makes == "market_scan":
                    if not rec.get("location"):
                        continue
                    self.db.execute(
                        "INSERT INTO market_scans (game, captured_at, location, item, buy_price, sell_price, avg_trades,"
                        " avg_isk_traded, buy_change_7d, sell_change_7d, s2b_volume, s2b_trades, bfs_volume, bfs_trades,"
                        " screenshot) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (shot["game"], shot["captured_at"], *(_db_value(rec.get(k)) for k in MARKET_FIELDS), h),
                    )
                    added += 1
            self.db.execute("UPDATE screenshots SET status='accepted', screen=?, decided_at=?, rows_added=? WHERE hash=?",
                            (view["screen"].name, _now(), added, h))
        return added

    def reject(self, h: str) -> None:
        with self.db:
            self.db.execute("UPDATE screenshots SET status='rejected', decided_at=? WHERE hash=? AND status!='accepted'",
                            (_now(), h))

    # --- reading the ledger ----------------------------------------------------------------

    def ignored(self, game: str) -> set[str]:
        return {r[0] for r in self.db.execute("SELECT item FROM ignored_items WHERE game = ?", (game,))}

    def set_ignored(self, game: str, item: str, ignore: bool) -> None:
        with self.db:
            if ignore:
                self.db.execute("INSERT OR IGNORE INTO ignored_items (game, item) VALUES (?, ?)", (game, item))
            else:
                self.db.execute("DELETE FROM ignored_items WHERE game = ? AND item = ?", (game, item))

    def market(self, game: str) -> list[sqlite3.Row]:
        """The newest market row per item and station."""
        return self.db.execute(
            "SELECT * FROM market_scans m WHERE game = ? AND id = (SELECT id FROM market_scans n WHERE n.game = m.game"
            " AND n.item = m.item AND n.location = m.location ORDER BY captured_at DESC, id DESC LIMIT 1)"
            " ORDER BY item", (game,)).fetchall()

    def order_snapshots(self, game: str) -> list[sqlite3.Row]:
        return self.db.execute("SELECT * FROM order_snapshots WHERE game = ? ORDER BY captured_at, id",
                               (game,)).fetchall()

    def fills(self, game: str, limit: int = 500) -> list[sqlite3.Row]:
        return self.db.execute("SELECT * FROM fills WHERE game = ? ORDER BY time DESC, id LIMIT ?",
                               (game, limit)).fetchall()

    def stats(self, game: str | None = None) -> dict[str, int]:
        cond, args = ("WHERE game = ?", (game,)) if game else ("", ())
        return {
            "fills": self.db.execute(f"SELECT COUNT(*) FROM fills {cond}", args).fetchone()[0],
            "order_rows": self.db.execute(f"SELECT COUNT(*) FROM order_snapshots {cond}", args).fetchone()[0],
            "waiting": len(self.screenshots("waiting")),
            "to_review": len(self.screenshots("read")),
        }
