"""Command line: extract one screenshot, or run the golden test over a game's samples.

    python -m tracker extract samples/eve/history-01.png --game eve
    python -m tracker golden --game eve
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path
from typing import Any

from .adapter import ADAPTER_DIR, Adapter, load_adapter
from .checks import run_checks
from .compare import as_rows, compare
from .normalize import normalize
from .stitch import key_for, stitch

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache" / "raw"
DATA = ROOT / "data"


def _cache_key(adapter_game: str, image: Path, model: str, effort: str) -> str:
    h = hashlib.sha256()
    h.update(image.read_bytes())
    h.update((ADAPTER_DIR / f"{adapter_game}.yaml").read_bytes())
    h.update(f"{model}|{effort}".encode())
    return h.hexdigest()[:32]


def read_screenshot(adapter: Adapter, image: Path, screen_name: str | None, *, model: str, effort: str,
                    offline: bool, extractor_box: list) -> tuple[str, dict[str, Any]]:
    """Returns (screen name, raw cells).

    Order: a sidecar file written by hand or by Claude in chat (<image>.raw.json), then the
    cache, then the API. The sidecar path needs no API key at all.
    """
    sidecar = sidecar_path(image)
    if sidecar.exists():
        data = json.loads(sidecar.read_text())
        adapter.screen(data["screen"])  # fails early on a wrong screen name
        return data["screen"], data["raw"]
    CACHE.mkdir(parents=True, exist_ok=True)
    cached = CACHE / f"{_cache_key(adapter.game, image, model, effort)}.json"
    if cached.exists():
        data = json.loads(cached.read_text())
        return data["screen"], data["raw"]
    if offline:
        raise SystemExit(f"{image.name}: no {sidecar.name} and not in the cache, and --offline was given")
    if not extractor_box:
        from .extract import Extractor  # imported late so offline runs need no API key
        extractor_box.append(Extractor(adapter, model=model, effort=effort))
    extractor = extractor_box[0]
    screen = adapter.screen(screen_name) if screen_name else None
    screen, raw = extractor.extract(image, screen)
    cached.write_text(json.dumps({"screen": screen.name, "raw": raw}, indent=1))
    return screen.name, raw


def sidecar_path(image: Path) -> Path:
    return image.with_name(image.stem + ".raw.json")


def reading_prompt(adapter: Adapter) -> str:
    """Instructions for reading a screenshot without the API, e.g. pasted into a Claude chat."""
    from .extract import SYSTEM
    parts = [SYSTEM, "", adapter.classify_instructions(), "",
             "Then read the screenshot following the rules for that screen below, and reply with only "
             'a JSON object {"screen": <screen name>, "raw": <object matching that screen\'s schema>}.']
    for screen in adapter.screens.values():
        parts += ["", f"=== Screen \"{screen.name}\" ===", screen.instructions(), "Schema for \"raw\":",
                  json.dumps(screen.raw_schema(), indent=1)]
    return "\n".join(parts)


def cmd_prompt(args: argparse.Namespace) -> int:
    print(reading_prompt(load_adapter(args.game)))
    return 0


def _ledger(args: argparse.Namespace):
    from .ledger import Ledger
    return Ledger(Path(args.data))


def cmd_import(args: argparse.Namespace) -> int:
    ledger = _ledger(args)
    for name in args.images:
        image = Path(name)
        h, new = ledger.add_screenshot(args.game, image.read_bytes(), image.name, args.captured_at)
        side = sidecar_path(image)
        if new and side.exists():  # a reading made earlier travels with the image
            data = json.loads(side.read_text())
            ledger.save_reading(h, data["screen"], data["raw"])
        print(f"{h[:12]}  {image.name}: {'added' if new else 'already uploaded'}, {ledger.screenshot(h)['status']}")
    return 0


def cmd_queue(args: argparse.Namespace) -> int:
    """Screenshots waiting to be read, with where each reading must be saved."""
    ledger = _ledger(args)
    waiting = ledger.screenshots("waiting")
    for shot in waiting:
        print(f"{shot['hash'][:12]}  {shot['game']}  {ledger.image_path(shot['hash'])}  ->  "
              f"{ledger.raw_path(shot['hash'])}")
    print(f"{len(waiting)} waiting to be read")
    return 0


def cmd_review(args: argparse.Namespace) -> int:
    """Text version of the review page; --accept adds the rows."""
    ledger = _ledger(args)
    matches = [s for s in ledger.screenshots() if s["hash"].startswith(args.hash)]
    if len(matches) != 1:
        raise SystemExit(f"{len(matches)} screenshots match {args.hash!r}")
    h = matches[0]["hash"]
    view = ledger.preview(h)
    if not view["read"]:
        raise SystemExit("not read yet; see 'python -m tracker queue'")
    print(f"{matches[0]['filename']}: {view['screen'].name}, " + ", ".join(f"{n} {k}" for k, n in view["counts"].items())
          + f", {view['flag_count']} flagged, {len(view['partial'])} cut off, {len(view['errors'])} unreadable")
    for r in view["rows"]:
        if r["flags"]:
            rec = r["record"]
            print(f"  FLAG {rec.get('time', '')} {rec['item']}: {'; '.join(r['flags'])}")
    if args.accept:
        print(f"accepted: {ledger.accept(h)} rows added")
    return 0


def cmd_rebuild(args: argparse.Namespace) -> int:
    """Rebuild the ledger from log.jsonl, images and readings into a new folder, and compare."""
    from .ledger import Ledger, rebuild
    counts = rebuild(Path(args.data), Path(args.out))
    old, new = Ledger(Path(args.data)), Ledger(Path(args.out))
    print(", ".join(f"{n} {k}" for k, n in sorted(counts.items())))
    same = True
    for table in ("fills", "order_snapshots", "market_scans"):
        a = old.db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
        b = new.db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
        same &= a == b
        print(f"{table}: {a} now, {b} rebuilt")
    print("The log holds everything." if same else "Counts differ: keep the current ledger and tell Claude.")
    return 0 if same else 1


def cmd_backup(args: argparse.Namespace) -> int:
    ledger = _ledger(args)
    path = ledger.backup("command")
    print(f"backup: {path}")
    if ledger.last_mirror_error:
        print(ledger.last_mirror_error)
    if args.export:
        Path(args.export).write_bytes(ledger.export_zip())
        print(f"spreadsheets: {args.export}")
    return 0


def cmd_serve(args: argparse.Namespace) -> int:
    import uvicorn
    from .web import create_app
    url = f"http://{args.host}:{args.port}"
    print(f"\nWealth tracker: open {url} in your browser.")
    print("Leave this window open while you use it. Ctrl+C here stops it.\n")
    if not args.no_browser:
        import threading
        import webbrowser
        threading.Timer(1.5, webbrowser.open, [url]).start()
    uvicorn.run(create_app(Path(args.data)), host=args.host, port=args.port)
    return 0


def _expected_screen(answer: Path) -> str | None:
    for line in answer.read_text().splitlines():
        if line.startswith("# screen:"):
            return line.split(":", 1)[1].strip()
    return None


def cmd_extract(args: argparse.Namespace) -> int:
    adapter = load_adapter(args.game)
    image = Path(args.image)
    screen_name, raw = read_screenshot(adapter, image, args.screen, model=args.model, effort=args.effort,
                                       offline=args.offline, extractor_box=[])
    screen = adapter.screen(screen_name)
    result = normalize(screen, raw, source=image.name)
    problems = run_checks(screen, result["records"])
    columns = [f for f in screen.fields if f != "shown_unit_price"] + list(screen.derive)
    if screen.sections:
        columns.insert(0, "side")
    print(f"{image.name}: {screen_name}, {len(result['records'])} rows, "
          f"{len(result['partial'])} cut off, {len(result['errors'])} unreadable, {len(problems)} flagged")
    print(",".join(columns))
    for row in as_rows(result["records"], columns):
        print(",".join(f'"{c}"' if "," in c else c for c in row))
    for e in result["errors"]:
        print(f"UNREADABLE row {e['row']}: {e['error']}", file=sys.stderr)
    for p in problems:
        print(f"FLAG {p['check']} row {p['row']['row'] if p['row'] else '?'}: {p['detail']}", file=sys.stderr)
    if args.out:
        Path(args.out).write_text(json.dumps(raw, indent=1))
    return 0


def cmd_golden(args: argparse.Namespace) -> int:
    adapter = load_adapter(args.game)
    sample_dir = ROOT / "samples" / args.game
    answers = sorted(sample_dir.glob("*.expected.csv"))
    if args.sample:
        answers = [a for a in answers if a.name.startswith(tuple(args.sample))]
    if not answers:
        raise SystemExit(f"no answer files in {sample_dir}")
    box: list = []
    lines: list[str] = [f"# Golden run: {adapter.name}", ""]
    all_passed = True
    history_pages: list[list[dict[str, Any]]] = []
    for answer in answers:
        image = answer.with_name(answer.name.replace(".expected.csv", ".png"))
        want_screen = _expected_screen(answer)
        screen_name, raw = read_screenshot(adapter, image, None, model=args.model, effort=args.effort,
                                           offline=args.offline, extractor_box=box)
        screen = adapter.screen(screen_name)
        result = normalize(screen, raw, source=image.name)
        problems = run_checks(screen, result["records"])
        report = compare(result["records"], answer)
        classified_ok = want_screen is None or want_screen == screen_name
        passed = report["passed"] and classified_ok and not result["errors"]
        all_passed &= passed
        if screen.makes == "fill":
            history_pages.append(result["records"])
        lines.append(f"## {image.name}: {'PASS' if passed else 'FAIL'}")
        lines.append(f"- screen: {screen_name}" + ("" if classified_ok else f" (expected {want_screen})"))
        lines.append(f"- rows: {report['correct']} of {report['expected']} correct, {report['extracted']} extracted, "
                     f"{len(result['partial'])} cut-off rows set aside, {len(result['errors'])} unreadable")
        lines.append(f"- flagged by checks: {len(problems)}")
        for w in report["wrong"]:
            diffs = "; ".join(f"{c}: expected {e!r}, got {g!r}" for c, (e, g) in w["fields"].items())
            lines.append(f"  - row {w['expected_row']}: {diffs}")
        for m in report["missing"]:
            lines.append(f"  - missing: {', '.join(m)}")
        for x in report["extra"]:
            lines.append(f"  - extra: {', '.join(x)}")
        for p in problems:
            lines.append(f"  - flag {p['check']} row {p['row']['row'] if p['row'] else '?'}: {p['detail']}")
        lines.append("")

    if history_pages:
        screen = next(s for s in adapter.screens.values() if s.makes == "fill")
        joined = stitch(history_pages, key_for(screen.row_key))
        lines.append("## Stitched history")
        lines.append(f"- {sum(map(len, history_pages))} rows on pages, {len(joined['rows'])} after joining")
        for j in joined["joins"]:
            note = "no shared rows, a gap is possible" if j["gap_possible"] else f"{j['overlap']} shared rows"
            if j.get("ambiguous"):
                note += ", identical rows at the seam: confirm in review"
            lines.append(f"- page {j['page'] + 1}: {note}")
        lines.append("")

    if box and box[0].stats.calls:
        stats = box[0].stats
        cost = stats.cost_usd(args.model)
        lines.append(f"## Cost and time (new API calls only, {args.model} at effort {args.effort})")
        lines.append(f"- {stats.calls} calls, {stats.input_tokens:,} input and {stats.output_tokens:,} output tokens")
        if cost is not None:
            lines.append(f"- about ${cost:.3f} in total, ${cost / max(1, len(answers)):.3f} per screenshot")
        lines.append(f"- {stats.seconds:.0f} s in total, {stats.seconds / max(1, len(answers)):.0f} s per screenshot")
        lines.append(f"- served by: {', '.join(sorted(set(stats.models)))}")
    else:
        lines.append("No API calls were made: every screenshot came from a .raw.json file or the cache.")
    lines.append("")
    lines.append(f"**Result: {'PASS' if all_passed else 'FAIL'}**")
    text = "\n".join(lines)
    print(text)
    if args.report:
        Path(args.report).parent.mkdir(parents=True, exist_ok=True)
        Path(args.report).write_text(text + "\n")
    return 0 if all_passed else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="tracker")
    sub = parser.add_subparsers(dest="command", required=True)

    def common(p: argparse.ArgumentParser) -> None:
        p.add_argument("--game", default="eve")
        p.add_argument("--model", default="claude-opus-5-5")
        p.add_argument("--effort", default="medium", choices=["low", "medium", "high", "xhigh", "max"])
        p.add_argument("--offline", action="store_true", help="use cached results only; never call the API")

    p = sub.add_parser("extract", help="read one screenshot and print its rows")
    p.add_argument("image")
    p.add_argument("--screen", help="skip classification and use this screen")
    p.add_argument("--out", help="save the raw cells as JSON")
    common(p)
    p.set_defaults(func=cmd_extract)

    p = sub.add_parser("import", help="add screenshots to the ledger's review queue")
    p.add_argument("images", nargs="+")
    p.add_argument("--game", default="eve")
    p.add_argument("--captured-at", help="when the screen was shown, 'YYYY-MM-DD HH:MM:SS' (orders screens)")
    p.add_argument("--data", default=str(DATA))
    p.set_defaults(func=cmd_import)

    p = sub.add_parser("queue", help="list screenshots waiting to be read")
    p.add_argument("--data", default=str(DATA))
    p.set_defaults(func=cmd_queue)

    p = sub.add_parser("review", help="show what accepting a screenshot would add")
    p.add_argument("hash", help="the first characters of the screenshot hash")
    p.add_argument("--accept", action="store_true")
    p.add_argument("--data", default=str(DATA))
    p.set_defaults(func=cmd_review)

    p = sub.add_parser("serve", help="run the upload and review web app")
    p.add_argument("--data", default=str(DATA))
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--no-browser", action="store_true", help="do not open the browser")
    p.set_defaults(func=cmd_serve)

    p = sub.add_parser("rebuild", help="rebuild the ledger from the log, images and readings into a new folder")
    p.add_argument("--data", default=str(DATA))
    p.add_argument("--out", required=True, help="an empty folder for the rebuilt ledger")
    p.set_defaults(func=cmd_rebuild)

    p = sub.add_parser("backup", help="back up the database now (and copy to your extra folder)")
    p.add_argument("--data", default=str(DATA))
    p.add_argument("--export", help="also save every table as CSV files in this .zip")
    p.set_defaults(func=cmd_backup)

    p = sub.add_parser("prompt", help="print reading instructions for use without an API key")
    p.add_argument("--game", default="eve")
    p.set_defaults(func=cmd_prompt)

    p = sub.add_parser("golden", help="check every sample against its answer file")
    p.add_argument("--report", help="also write the report to this file")
    p.add_argument("--sample", action="append", help="only samples whose name starts with this (repeatable)")
    common(p)
    p.set_defaults(func=cmd_golden)

    args = parser.parse_args(argv)
    return args.func(args)
