"""The ledger: every accepted screenshot and the rows it added, in one SQLite file.

Flow for each screenshot: upload (stored by image hash, so the same image is never added
twice) -> read (a .raw.json from Claude in chat, or the API) -> preview (rows marked new,
already in the ledger, or flagged) -> accept or reject. Nothing reaches the ledger tables
without an accept.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import shutil
import sqlite3
import zipfile
from collections import Counter
from datetime import datetime, timedelta, timezone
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
CREATE TABLE IF NOT EXISTS fee_history (     -- your real fee rates, each from a date on; the adapter's are the fallback
    game TEXT NOT NULL,
    since TEXT NOT NULL,
    broker_fee_pct TEXT NOT NULL,
    sales_tax_pct TEXT NOT NULL,
    PRIMARY KEY (game, since)
);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""

FILL_KEY = ("time", "item", "side", "quantity", "total", "location")
ORDER_KEY = ("item", "side", "location", "original_quantity")
MARKET_FIELDS = ("location", "item", "buy_price", "sell_price", "avg_trades", "avg_isk_traded", "buy_change_7d",
                 "sell_change_7d", "s2b_volume", "s2b_trades", "bfs_volume", "bfs_trades")
IMAGE_TYPES = {b"\x89PNG": ".png", b"\xff\xd8\xff": ".jpg", b"RIFF": ".webp"}


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


# "Screenshot 2026-11-23 041347.png" (Windows Snipping Tool), "2026-11-23_04-13-47.png" (ShareX),
# "capture_2026.11.23_04.13.47.png" and similar: a date, then a time, with or without separators.
_STAMP = re.compile(r"(20\d\d)[-._]?(\d\d)[-._]?(\d\d)[ _T-]?(\d\d)[-._:]?(\d\d)[-._:]?(\d\d)")


def time_from_filename(filename: str) -> str | None:
    """When the screenshot was taken, from the time stamp the screenshot tool puts in the name.

    The stamp is the computer's local time; the ledger keeps UTC, like EVE's own times.
    """
    m = _STAMP.search(filename)
    if not m:
        return None
    try:
        local = datetime(*(int(x) for x in m.groups()))
    except ValueError:
        return None
    return local.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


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
        self.last_mirror_error: str | None = None
        self._fix_capture_times()
        if not self.log_path.exists():
            self._start_log()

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
        now = _now()
        captured_at = captured_at or time_from_filename(filename) or now
        self.db.execute(
            "INSERT INTO screenshots (hash, game, filename, status, uploaded_at, captured_at) VALUES (?,?,?,?,?,?)",
            (h, game, filename, status, now, captured_at),
        )
        self.db.commit()
        self._log("upload", hash=h, game=game, filename=filename, uploaded_at=now, captured_at=captured_at)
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
            now = _now()
            self.db.execute("UPDATE screenshots SET status='accepted', screen=?, decided_at=?, rows_added=? WHERE hash=?",
                            (view["screen"].name, now, added, h))
        self._log("accept", hash=h, at=now, rows_added=added)
        return added

    def reject(self, h: str) -> None:
        shot = self.screenshot(h)
        if shot is None or shot["status"] == "accepted":
            return
        now = _now()
        with self.db:
            self.db.execute("UPDATE screenshots SET status='rejected', decided_at=? WHERE hash=? AND status!='accepted'",
                            (now, h))
        self._log("reject", hash=h, at=now)

    # --- reading the ledger ----------------------------------------------------------------

    def ignored(self, game: str) -> set[str]:
        return {r[0] for r in self.db.execute("SELECT item FROM ignored_items WHERE game = ?", (game,))}

    def set_ignored(self, game: str, item: str, ignore: bool) -> None:
        with self.db:
            if ignore:
                self.db.execute("INSERT OR IGNORE INTO ignored_items (game, item) VALUES (?, ?)", (game, item))
            else:
                self.db.execute("DELETE FROM ignored_items WHERE game = ? AND item = ?", (game, item))
        self._log("ignore" if ignore else "unignore", game=game, item=item)

    # --- fees and settings -----------------------------------------------------------------

    def fee_rules(self, game: str) -> list[dict[str, Any]]:
        """Fee rates by start date, oldest first: yours from the Data page, else the adapter's placeholders."""
        mine = [{"since": r["since"], "broker_fee_pct": Decimal(r["broker_fee_pct"]),
                 "sales_tax_pct": Decimal(r["sales_tax_pct"]), "yours": True}
                for r in self.db.execute("SELECT * FROM fee_history WHERE game = ? ORDER BY since", (game,))]
        if mine:
            return mine
        return [{"since": f["since"], "broker_fee_pct": Decimal(str(f["broker_fee_pct"])),
                 "sales_tax_pct": Decimal(str(f["sales_tax_pct"])), "yours": False}
                for f in sorted(self.adapter(game).fees, key=lambda f: f["since"])]

    def fees_at(self, game: str, when: str | None = None) -> tuple[Decimal, Decimal]:
        """(broker fee, sales tax) as fractions, for a trade at `when` ('YYYY-MM-DD...'; default today)."""
        rules = self.fee_rules(game)
        if not rules:
            return Decimal(0), Decimal(0)
        when = when or datetime.now(timezone.utc).strftime("%Y-%m-%d")
        live = [f for f in rules if f["since"] <= when[:10]] or rules[:1]
        f = live[-1]
        return f["broker_fee_pct"] / 100, f["sales_tax_pct"] / 100

    def set_fees(self, game: str, since: str, broker_fee_pct: Decimal, sales_tax_pct: Decimal) -> None:
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO fee_history (game, since, broker_fee_pct, sales_tax_pct)"
                            " VALUES (?,?,?,?)", (game, since, str(broker_fee_pct), str(sales_tax_pct)))
        self._log("fees", game=game, since=since, broker_fee_pct=str(broker_fee_pct), sales_tax_pct=str(sales_tax_pct))

    def setting(self, key: str, default: str = "") -> str:
        row = self.db.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return row[0] if row else default

    def set_setting(self, key: str, value: str) -> None:
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", (key, value))
        self._log("setting", key=key, value=value)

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

    # --- keeping data safe -------------------------------------------------------------------
    #
    # Three layers, so a real trade once accepted is never lost:
    # 1. data/log.jsonl: every upload, accept, reject, hide and fee change, one line each, only ever
    #    appended. With data/images and data/raw it rebuilds the whole ledger (`python -m tracker rebuild`).
    # 2. data/backups/: a copy of the database at start-up and after changes (newest 20, plus one a day).
    # 3. An extra folder of your choice (OneDrive, Google Drive, a USB stick) gets the log, readings,
    #    images, newest backup and CSV export after every change.

    @property
    def log_path(self) -> Path:
        return self.dir / "log.jsonl"

    def _log(self, event: str, **fields: Any) -> None:
        line = json.dumps({"event": event, "logged_at": _now(), **fields}, ensure_ascii=False)
        with self.log_path.open("a", encoding="utf-8") as f:
            f.write(line + "\n")

    def _start_log(self) -> None:
        """First run with a log: write what the database already holds, so the log is complete."""
        for s in self.db.execute("SELECT * FROM screenshots ORDER BY uploaded_at, filename"):
            self._log("upload", hash=s["hash"], game=s["game"], filename=s["filename"], uploaded_at=s["uploaded_at"],
                      captured_at=s["captured_at"])
        for s in self.db.execute("SELECT * FROM screenshots WHERE status IN ('accepted','rejected')"
                                 " ORDER BY decided_at, filename"):
            if s["status"] == "accepted":
                self._log("accept", hash=s["hash"], at=s["decided_at"], rows_added=s["rows_added"])
            else:
                self._log("reject", hash=s["hash"], at=s["decided_at"])
        for r in self.db.execute("SELECT * FROM ignored_items"):
            self._log("ignore", game=r["game"], item=r["item"])
        for r in self.db.execute("SELECT * FROM fee_history ORDER BY since"):
            self._log("fees", game=r["game"], since=r["since"], broker_fee_pct=r["broker_fee_pct"],
                      sales_tax_pct=r["sales_tax_pct"])

    def _fix_capture_times(self) -> None:
        """Screenshots uploaded before the time stamp in the file name was used got the upload time.

        Orders and market rows carry the screenshot's time, so they are corrected too. Runs once per
        screenshot: afterwards captured_at no longer equals uploaded_at.
        """
        rows = self.db.execute("SELECT hash, filename FROM screenshots WHERE captured_at = uploaded_at").fetchall()
        fixes = [(t, r["hash"]) for r in rows if (t := time_from_filename(r["filename"]))]
        if not fixes:
            return
        self.backup("before correcting screenshot times")
        with self.db:
            for t, h in fixes:
                self.db.execute("UPDATE screenshots SET captured_at = ? WHERE hash = ?", (t, h))
                self.db.execute("UPDATE order_snapshots SET captured_at = ? WHERE screenshot = ?", (t, h))
                self.db.execute("UPDATE market_scans SET captured_at = ? WHERE screenshot = ?", (t, h))

    def backups(self) -> list[Path]:
        return sorted((self.dir / "backups").glob("ledger-*.sqlite"))

    def backup(self, reason: str = "change", min_gap_minutes: int = 0) -> Path | None:
        """Copy the database to data/backups/ (a consistent copy, even while the app runs)."""
        folder = self.dir / "backups"
        folder.mkdir(exist_ok=True)
        existing = self.backups()
        stamp = datetime.now()
        if existing and min_gap_minutes:
            last = datetime.fromtimestamp(existing[-1].stat().st_mtime)
            if stamp - last < timedelta(minutes=min_gap_minutes):
                return None
        target = folder / f"ledger-{stamp:%Y%m%d-%H%M%S}.sqlite"
        out = sqlite3.connect(target)
        with out:
            self.db.backup(out)
        out.close()
        self._prune_backups()
        self.last_mirror_error = self.mirror()
        return target

    def _prune_backups(self, keep_newest: int = 20) -> None:
        """Keep the newest 20 and the last one of every day; never delete the only copy of a day."""
        files = self.backups()
        last_of_day: dict[str, Path] = {}
        for f in files:
            last_of_day[f.name[7:15]] = f
        keep = set(files[-keep_newest:]) | set(last_of_day.values())
        for f in files:
            if f not in keep:
                f.unlink()

    def mirror(self) -> str | None:
        """Copy everything needed to rebuild the ledger to the extra folder, if one is set."""
        target = self.setting("mirror_folder")
        if not target:
            return None
        root = Path(target).expanduser() / "WealthTracker-data"
        try:
            for sub in ("images", "raw"):
                (root / sub).mkdir(parents=True, exist_ok=True)
                for f in (self.dir / sub).iterdir():
                    dest = root / sub / f.name
                    if f.is_file() and (not dest.exists() or dest.stat().st_size != f.stat().st_size):
                        shutil.copy2(f, dest)
            shutil.copy2(self.log_path, root / "log.jsonl")
            newest = self.backups()
            if newest:
                shutil.copy2(newest[-1], root / "ledger.sqlite")
            (root / "export.zip").write_bytes(self.export_zip())
        except OSError as e:
            return f"could not copy to {root}: {e}"
        return None

    # --- export ---------------------------------------------------------------------------------

    EXPORTS = {
        "trades.csv": "SELECT game, time, item, side, quantity, unit_price, total, location, screenshot FROM fills"
                      " ORDER BY game, time, id",
        "orders.csv": "SELECT game, captured_at, item, side, price, remaining_quantity, original_quantity, location,"
                      " expires_in, screenshot FROM order_snapshots ORDER BY game, captured_at, id",
        "market_scans.csv": "SELECT game, captured_at, location, item, buy_price, sell_price, avg_trades, avg_isk_traded,"
                            " buy_change_7d, sell_change_7d, s2b_volume, s2b_trades, bfs_volume, bfs_trades, screenshot"
                            " FROM market_scans ORDER BY game, captured_at, id",
        "screenshots.csv": "SELECT hash, game, filename, screen, status, captured_at, uploaded_at, decided_at, rows_added"
                           " FROM screenshots ORDER BY uploaded_at, filename",
        "hidden_items.csv": "SELECT game, item FROM ignored_items ORDER BY game, item",
        "fees.csv": "SELECT game, since, broker_fee_pct, sales_tax_pct FROM fee_history ORDER BY game, since",
    }

    def export_zip(self) -> bytes:
        """Every table as a CSV file (opens in Excel or Google Sheets), zipped."""
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for name, sql in self.EXPORTS.items():
                cur = self.db.execute(sql)
                text = io.StringIO()
                w = csv.writer(text)
                w.writerow([d[0] for d in cur.description])
                w.writerows(tuple(r) for r in cur)
                z.writestr(name, text.getvalue())
        return buf.getvalue()

    # --- how complete the trade history is ---------------------------------------------------

    def coverage(self, game: str) -> dict[str, Any]:
        """Which stretch of time your trade history covers, and where a trade could be missing.

        Pages are joined like the game shows them, newest first. Where two neighbouring pages share
        no row, nothing proves that no trade sits between them. A row cut off at the image edge is
        listed when no other screenshot added it.
        """
        adapter = self.adapter(game)
        screen = next((s for s in adapter.screens.values() if s.makes == "fill"), None)
        pages, cut_off = [], []
        for s in self.db.execute("SELECT * FROM screenshots WHERE game = ? AND status = 'accepted' AND screen = ?",
                                 (game, screen.name if screen else "")):
            try:
                data = json.loads(self.raw_path(s["hash"]).read_text())
            except (OSError, ValueError):
                continue
            result = normalize(screen, data["raw"], source=s["filename"])
            if result["records"]:
                pages.append(result["records"])
            for p in result["partial"]:
                try:
                    rec = normalize(screen, {"sections": [{"name": p["section"],
                                                           "rows": [dict(p["raw"], partial=False)]}]})["records"]
                except Exception:  # noqa: BLE001 - a half-read row may not parse at all
                    rec = []
                if rec and not self._known_fill_count(game, self._fill_key(rec[0]), exclude=""):
                    cut_off.append({"record": rec[0], "screenshot": s["filename"]})
        # Walk back in time, newest page first. A page joins safely when it reaches the oldest time
        # covered so far and shares a row with what is covered; otherwise a trade could hide between.
        gaps = []
        covered: set = set()
        frontier = None
        for page in sorted(pages, key=lambda p: max(r["time"] for r in p), reverse=True):
            keys = {self._fill_key(r) for r in page}
            newest, oldest = max(r["time"] for r in page), min(r["time"] for r in page)
            if frontier is not None and oldest < frontier and (newest < frontier or not keys & covered):
                gaps.append({"after": _db_value(newest), "before": _db_value(frontier)})
            covered |= keys
            frontier = oldest if frontier is None else min(frontier, oldest)
        first, last = self.db.execute("SELECT MIN(time), MAX(time) FROM fills WHERE game = ?", (game,)).fetchone()
        uniq = {(c["record"]["time"], c["record"]["item"], c["record"]["quantity"]): c for c in cut_off}
        return {"first": first, "last": last, "pages": len(pages), "gaps": gaps, "cut_off": list(uniq.values()),
                "fills": self.stats(game)["fills"]}


def rebuild(data_dir: Path, out_dir: Path) -> dict[str, int]:
    """Make a fresh ledger in out_dir from data_dir's log, images and readings alone.

    Proves that the log plus the saved files hold everything: the rebuilt ledger should match.
    """
    src = Path(data_dir)
    out = Path(out_dir)
    if (out / "ledger.sqlite").exists():
        raise FileExistsError(out / "ledger.sqlite")
    for sub in ("images", "raw"):
        shutil.copytree(src / sub, out / sub, dirs_exist_ok=True)
    events = [json.loads(line) for line in (src / "log.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]
    (out / "log.jsonl").write_text("", encoding="utf-8")  # the new ledger writes its own log as it replays
    new = Ledger(out)
    counts: Counter = Counter()
    for e in events:
        kind = e["event"]
        if kind == "upload":
            if new.screenshot(e["hash"]):
                continue
            new.db.execute("INSERT INTO screenshots (hash, game, filename, status, uploaded_at, captured_at)"
                           " VALUES (?,?,?,?,?,?)", (e["hash"], e["game"], e["filename"],
                                                    "read" if new.raw_path(e["hash"]).exists() else "waiting",
                                                    e["uploaded_at"], e["captured_at"]))
            new.db.commit()
            new._log("upload", **{k: e[k] for k in ("hash", "game", "filename", "uploaded_at", "captured_at")})
        elif kind == "accept":
            if not new.raw_path(e["hash"]).exists():
                counts["missing readings"] += 1   # its rows cannot come back: the reading file is gone
                continue
            new.accept(e["hash"])
        elif kind == "reject":
            new.reject(e["hash"])
        elif kind in ("ignore", "unignore"):
            new.set_ignored(e["game"], e["item"], kind == "ignore")
        elif kind == "fees":
            new.set_fees(e["game"], e["since"], Decimal(e["broker_fee_pct"]), Decimal(e["sales_tax_pct"]))
        elif kind == "setting" and e["key"] != "mirror_folder":  # never write into your extra folder from a test copy
            new.set_setting(e["key"], e["value"])
        counts[kind] += 1
    counts["fills"] = new.stats()["fills"]
    return dict(counts)
