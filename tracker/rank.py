"""Rank items for a passive trader: what earns the most per day for the ISK it ties up.

Everything comes from the ledger (fills and orders snapshots). For each item:

- buy price: your average buy fill, or else your current buy order's price
- sell price: your average sell fill, or else your current sell order's price
- margin per unit after fees: sell * (1 - broker - tax) - buy * (1 + broker)
  (buy orders and sell orders both pay the broker fee; sales tax is paid on sells)
- sold per day: units sold / days the ledger covers
- profit per day: margin per unit * sold per day
- ISK tied up: open buy orders (remaining * price) + open sell orders (remaining * buy price),
  from the newest orders snapshot; without one, a week of sales at the buy price
- weekly return: profit per week / ISK tied up
- price changes: how often your orders for the item were modified between snapshots.
  Each change costs a check-in and a fee, so frequent changes push an item down.

Verdict: keep (good margin and it sells), watch (thin margin, few sales, or many price
changes), drop (loses money after fees), or not enough data.

Market scans (screenshots of a site like Adam4EVE) add market-wide numbers for a station:
buy and sell price, how many units a day sell into buy orders (S2B: what fills your buys)
and get bought from sell orders (BfS: what fills your sells), and the 7-day price change.
They do two things:

- For items you trade, they check your numbers against the market today.
- Items you don't trade yet become candidates: "try" when the margin after fees is good,
  both sides trade often and prices are steady; "skip" with the reason otherwise. Candidates
  that look like your best items (shared name words, like other Heavy Missiles) rank higher.
  Expected profit assumes you get MARKET_SHARE of the daily trade.
"""

from __future__ import annotations

import re

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal

from .ledger import ORDER_KEY, Ledger

KEEP_MARGIN = 0.10      # at least 10% after fees
WATCH_MARGIN = 0.03     # under 3% after fees is not worth a check-in
MIN_SALES = 2           # sell fills needed before trusting the numbers
MAX_CHANGES_PER_WEEK = 7

MARKET_SHARE = 0.2      # part of the market's daily trade you can expect to win
TRY_MARGIN = 0.15       # candidates need 15% after fees
MIN_S2B_TRADES = 5      # sales into buy orders a day: below this your buy order fills slowly
MIN_BFS_TRADES = 10     # buys from sell orders a day: below this your stock sells slowly
MAX_MOVE_7D = 20.0      # % price move in a week: above this the spread is a crash or spike
MAX_REAL_MARGIN = 3.0  # over 300% after fees the top buy order is a lowball that real sellers rarely hit
LIKE_THRESHOLD = 0.34   # name similarity needed to call a candidate "like" one of your best items


@dataclass
class ItemRank:
    item: str
    bought: int = 0
    sold: int = 0
    buy_fills: int = 0
    sell_fills: int = 0
    buy_total: Decimal = Decimal(0)
    sell_total: Decimal = Decimal(0)
    buy_price: Decimal | None = None
    sell_price: Decimal | None = None
    buy_price_from: str = ""
    sell_price_from: str = ""
    margin: Decimal | None = None
    margin_pct: float | None = None
    sold_per_day: float = 0.0
    profit_per_day: Decimal | None = None
    tied_up: Decimal = Decimal(0)
    weekly_return: float | None = None
    price_changes: int = 0
    changes_per_week: float = 0.0
    locations: set[str] = field(default_factory=set)
    verdict: str = ""
    reason: str = ""
    traded: bool = False
    # From the newest market scan.
    market: dict | None = None
    m_margin_pct: float | None = None
    m_units_per_day: int = 0
    m_trades_per_day: tuple[int, int] = (0, 0)
    m_move_7d: float = 0.0
    est_profit_per_day: Decimal | None = None
    est_isk_needed: Decimal | None = None
    est_weekly_return: float | None = None
    like: str = ""
    score: float = 0.0


def current_fees(ledger: Ledger, game: str) -> tuple[Decimal, Decimal]:
    fees = sorted(ledger.adapter(game).fees, key=lambda f: f["since"])
    today = datetime.now().strftime("%Y-%m-%d")
    live = [f for f in fees if f["since"] <= today] or fees
    if not live:
        return Decimal(0), Decimal(0)
    f = live[-1]
    return Decimal(str(f["broker_fee_pct"])) / 100, Decimal(str(f["sales_tax_pct"])) / 100


def rank(ledger: Ledger, game: str) -> dict:
    broker, tax = current_fees(ledger, game)
    ignored = ledger.ignored(game)
    fills = ledger.fills(game, limit=1_000_000)
    items: dict[str, ItemRank] = {}

    times = [datetime.strptime(f["time"], "%Y-%m-%d %H:%M") for f in fills]
    days = max((max(times) - min(times)).total_seconds() / 86400, 1.0) if times else 1.0

    for f in fills:
        r = items.setdefault(f["item"], ItemRank(f["item"]))
        r.locations.add(f["location"].split(" - ")[0])
        if f["side"] == "buy":
            r.bought += f["quantity"]
            r.buy_total += Decimal(f["total"])
            r.buy_fills += 1
        else:
            r.sold += f["quantity"]
            r.sell_total += Decimal(f["total"])
            r.sell_fills += 1

    # Orders: the newest snapshot gives current prices and ISK tied up; all snapshots give price changes.
    snaps = ledger.order_snapshots(game)
    latest_at = snaps[-1]["captured_at"] if snaps else None
    latest = [s for s in snaps if s["captured_at"] == latest_at]
    by_time: dict[str, list] = defaultdict(list)
    for s in snaps:
        by_time[s["captured_at"]].append(s)
    last_price: dict[tuple, Decimal] = {}
    for at in sorted(by_time):
        for s in by_time[at]:
            key = tuple(s[k] for k in ORDER_KEY)
            price = Decimal(s["price"])
            if key in last_price and last_price[key] != price:
                items.setdefault(s["item"], ItemRank(s["item"])).price_changes += 1
            last_price[key] = price
    snap_days = 1.0
    if len(by_time) > 1:
        first, last = (datetime.strptime(t[:16], "%Y-%m-%d %H:%M") for t in (min(by_time), max(by_time)))
        snap_days = max((last - first).total_seconds() / 86400, 1.0)

    open_orders: dict[str, list] = defaultdict(list)
    for s in latest:
        items.setdefault(s["item"], ItemRank(s["item"]))
        open_orders[s["item"]].append(s)

    for name in items:
        items[name].traded = True

    for m in ledger.market(game):
        r = items.setdefault(m["item"], ItemRank(m["item"]))
        if r.market is None or m["captured_at"] > r.market["captured_at"]:
            r.market = dict(m)

    for r in items.values():
        orders = open_orders.get(r.item, [])
        buy_orders = [o for o in orders if o["side"] == "buy"]
        sell_orders = [o for o in orders if o["side"] == "sell"]
        if r.bought:
            r.buy_price, r.buy_price_from = r.buy_total / r.bought, "your buys"
        elif buy_orders:
            r.buy_price, r.buy_price_from = Decimal(buy_orders[0]["price"]), "your buy order"
        if r.sold:
            r.sell_price, r.sell_price_from = r.sell_total / r.sold, "your sales"
        elif sell_orders:
            r.sell_price, r.sell_price_from = Decimal(sell_orders[0]["price"]), "your sell order"

        r.sold_per_day = r.sold / days
        if r.buy_price and r.sell_price:
            cost = r.buy_price * (1 + broker)
            r.margin = r.sell_price * (1 - broker - tax) - cost
            r.margin_pct = float(r.margin / cost)
            r.profit_per_day = r.margin * Decimal(str(r.sold_per_day)) if r.sold else None

        for o in buy_orders:
            r.tied_up += o["remaining_quantity"] * Decimal(o["price"])
        for o in sell_orders:
            r.tied_up += o["remaining_quantity"] * (r.buy_price or Decimal(o["price"]))
        if not orders and r.buy_price:
            r.tied_up = r.buy_price * Decimal(str(r.sold_per_day * 7))
        if r.profit_per_day is not None and r.tied_up > 0:
            r.weekly_return = float(r.profit_per_day * 7 / r.tied_up)
        r.changes_per_week = r.price_changes / snap_days * 7

    # Adam4EVE (market) versus what you actually did, on items you trade that were scanned.
    compare = _compare_with_market(items, ignored, broker, tax, days)
    share = compare["share"] if compare["share"] is not None else MARKET_SHARE

    for r in items.values():
        if r.market:
            _market_numbers(r, broker, tax, share)
        if r.traded:
            r.verdict, r.reason = _verdict(r)
            _market_check(r)
        else:
            r.verdict, r.reason = _candidate_verdict(r)

    visible = [r for r in items.values() if r.item not in ignored]
    winners = [r for r in visible if r.traded and r.verdict == "keep"]
    for r in visible:
        if not r.traded:
            r.like, sim = _most_like(r.item, winners)
            base = float(r.est_profit_per_day or 0)
            r.score = base * (1.5 if sim >= LIKE_THRESHOLD else 1.0)
            if r.like and r.verdict == "try":
                r.reason += f" Looks like {r.like}, one of your best items."
            elif r.like and r.verdict == "skip":
                r.reason = f"Looks like {r.like}, but: " + r.reason[0].lower() + r.reason[1:]

    mine = sorted((r for r in visible if r.traded),
                  key=lambda r: (_order[r.verdict], -(r.profit_per_day or Decimal(-10**18))))
    to_try = sorted((r for r in visible if r.verdict == "try"), key=lambda r: -r.score)
    skipped = sorted((r for r in visible if r.verdict == "skip"), key=lambda r: r.item)
    hidden = sorted((r for r in items.values() if r.item in ignored), key=lambda r: r.item)
    scans = ledger.db.execute("SELECT COUNT(DISTINCT screenshot), MAX(captured_at), COUNT(DISTINCT item)"
                              " FROM market_scans WHERE game = ?", (game,)).fetchone()
    return {"items": mine, "to_try": to_try, "skipped": skipped, "ignored": hidden, "days": days,
            "broker": broker, "tax": tax, "snapshots": len(by_time), "latest_snapshot": latest_at,
            "families": _families(winners), "compare": compare, "share": share,
            "share_measured": compare["share"] is not None, "market_scans": scans[0], "latest_scan": scans[1],
            "scanned_items": scans[2]}


_order = {"keep": 0, "watch": 1, "not enough data": 2, "drop": 3}
_WORD = re.compile(r"[a-z0-9]+")
_GENERIC = {"i", "ii", "iii", "s", "m", "l"}


def _words(name: str) -> set[str]:
    return {w for w in _WORD.findall(name.lower()) if w not in _GENERIC}


def _most_like(item: str, winners: list[ItemRank]) -> tuple[str, float]:
    """The winner sharing the most name words (Jaccard), if it shares enough."""
    mine = _words(item)
    best, best_sim = "", 0.0
    for w in winners:
        theirs = _words(w.item)
        if mine and theirs:
            sim = len(mine & theirs) / len(mine | theirs)
            if sim > best_sim:
                best, best_sim = w.item, sim
    return (best if best_sim >= LIKE_THRESHOLD else ""), best_sim


def _families(winners: list[ItemRank]) -> list[tuple[str, int]]:
    """Name endings your best items share, like 'Heavy Missile': where to look for more."""
    counts: dict[str, int] = defaultdict(int)
    for w in winners:
        words = [x for x in re.split(r"\s+", w.item.replace("'", "")) if x.lower() not in _GENERIC]
        if len(words) >= 2:
            counts[" ".join(words[-2:])] += 1
    return sorted(((f, n) for f, n in counts.items() if n >= 2), key=lambda x: -x[1])


def _margin_pct(buy: Decimal, sell: Decimal, broker: Decimal, tax: Decimal) -> float | None:
    cost = buy * (1 + broker)
    return float((sell * (1 - broker - tax) - cost) / cost) if cost else None


def _pearson(xs: list[float], ys: list[float]) -> float | None:
    n = len(xs)
    if n < 3:
        return None
    mx, my = sum(xs) / n, sum(ys) / n
    sx = sum((x - mx) ** 2 for x in xs) ** 0.5
    sy = sum((y - my) ** 2 for y in ys) ** 0.5
    if not sx or not sy:
        return None
    return sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / (sx * sy)


def _compare_with_market(items: dict, ignored: set[str], broker: Decimal, tax: Decimal, days: float) -> dict:
    """For items you trade that a market scan covers: market numbers next to yours.

    - margin: the market's margin after fees today versus the margin you actually made
    - prices: how far your average buy and sell prices sit from the market's
    - share: your units sold per day as a part of everything bought from sell orders (BfS),
      and your units bought per day as a part of everything sold into buy orders (S2B).
      The median share across items replaces the assumed MARKET_SHARE in the estimates.
    """
    rows = []
    for r in items.values():
        if not r.traded or not r.market or r.item in ignored:
            continue
        m = r.market
        m_buy, m_sell = Decimal(m["buy_price"]), Decimal(m["sell_price"])
        row = {"item": r.item, "m_margin": _margin_pct(m_buy, m_sell, broker, tax), "your_margin": r.margin_pct,
               "buy_vs_market": float(r.buy_price / m_buy - 1) if r.buy_price and r.bought else None,
               "sell_vs_market": float(r.sell_price / m_sell - 1) if r.sell_price and r.sold else None,
               "sell_share": None, "buy_share": None}
        if r.sold and m["bfs_volume"]:
            row["sell_share"] = (r.sold / days) / m["bfs_volume"]
        if r.bought and m["s2b_volume"]:
            row["buy_share"] = (r.bought / days) / m["s2b_volume"]
        rows.append(row)
    rows.sort(key=lambda x: x["item"])
    shares = sorted(min(x["sell_share"], 1.0) for x in rows if x["sell_share"])
    share = None
    if len(shares) >= 2:
        mid = len(shares) // 2
        share = shares[mid] if len(shares) % 2 else (shares[mid - 1] + shares[mid]) / 2
        share = min(max(share, 0.02), 0.8)
    pairs = [(x["m_margin"], x["your_margin"]) for x in rows if x["m_margin"] is not None and x["your_margin"] is not None
             and x["m_margin"] <= MAX_REAL_MARGIN]
    corr = _pearson([a for a, _ in pairs], [b for _, b in pairs])
    return {"rows": rows, "share": share, "shares_used": len(shares), "correlation": corr, "pairs": len(pairs)}


def _market_numbers(r: ItemRank, broker: Decimal, tax: Decimal, share: float = MARKET_SHARE) -> None:
    m = r.market
    buy, sell = Decimal(m["buy_price"]), Decimal(m["sell_price"])
    cost = buy * (1 + broker)
    margin = sell * (1 - broker - tax) - cost
    r.m_margin_pct = float(margin / cost) if cost else None
    r.m_units_per_day = min(m["s2b_volume"] or 0, m["bfs_volume"] or 0)
    r.m_trades_per_day = (m["s2b_trades"] or 0, m["bfs_trades"] or 0)
    r.m_move_7d = max(abs(float(m["buy_change_7d"] or 0)), abs(float(m["sell_change_7d"] or 0)))
    units = Decimal(str(r.m_units_per_day * share))
    r.est_profit_per_day = margin * units
    r.est_isk_needed = buy * units
    if r.est_isk_needed > 0:
        r.est_weekly_return = float(r.est_profit_per_day * 7 / r.est_isk_needed)


def _market_check(r: ItemRank) -> None:
    """Compare an item you trade with the market today."""
    if not r.market or r.m_margin_pct is None:
        return
    if r.verdict == "not enough data":
        r.verdict, r.reason = _candidate_verdict(r)
        r.verdict = {"try": "watch", "skip": "drop"}[r.verdict]
        r.reason = "From the market scan: " + r.reason
    elif r.m_margin_pct < WATCH_MARGIN and r.verdict == "keep":
        r.verdict = "watch"
        r.reason += f" But the market margin is down to {r.m_margin_pct:.0%} after fees now."
    elif r.m_move_7d > MAX_MOVE_7D and r.verdict == "keep":
        r.verdict = "watch"
        r.reason += f" But its price moved {r.m_move_7d:.0f}% this week."


def _candidate_verdict(r: ItemRank) -> tuple[str, str]:
    if not r.market or r.m_margin_pct is None:
        return "not enough data", "No market data."
    s2b, bfs = r.m_trades_per_day
    if bfs == 0:
        return "skip", "Nobody buys it from sell orders, so you could not sell it."
    if r.m_margin_pct > MAX_REAL_MARGIN:
        return "skip", (f"{r.m_margin_pct:.0%} after fees is not real: the top buy order is a lowball, and a "
                        "buy order at a normal price would not get these fills.")
    if r.m_margin_pct < TRY_MARGIN:
        return "skip", f"Only {r.m_margin_pct:.0%} after fees."
    if r.m_move_7d > MAX_MOVE_7D:
        return "skip", f"Price moved {r.m_move_7d:.0f}% this week: the spread is a crash or a spike."
    if s2b < MIN_S2B_TRADES:
        return "skip", f"Only {s2b} sales into buy orders a day: your buy order would fill slowly."
    if bfs < MIN_BFS_TRADES:
        return "skip", f"Only {bfs} buys from sell orders a day: your stock would sell slowly."
    return "try", f"{r.m_margin_pct:.0%} after fees, {s2b} and {bfs} trades a day, steady prices."


def _verdict(r: ItemRank) -> tuple[str, str]:
    if r.margin is None:
        missing = "a buy price" if r.buy_price is None else "a sell price"
        return "not enough data", f"No {missing} yet: it shows up once you have one in a screenshot."
    if r.margin <= 0:
        return "drop", "Loses money after fees at these prices."
    if r.margin_pct < WATCH_MARGIN:
        return "drop", f"Only {r.margin_pct:.0%} after fees: not worth a check-in."
    if r.sell_fills == 0:
        return "watch", "Good margin on paper, but nothing sold yet."
    if r.sell_fills < MIN_SALES:
        return "watch", "Good on paper, but sold only once so far."
    if r.changes_per_week > MAX_CHANGES_PER_WEEK:
        return "watch", f"Repriced {r.changes_per_week:.0f} times a week: too much upkeep for passive play."
    if r.margin_pct < KEEP_MARGIN:
        return "watch", f"{r.margin_pct:.0%} after fees: thin, keep an eye on it."
    return "keep", f"{r.margin_pct:.0%} after fees and it sells steadily."
