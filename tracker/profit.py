"""Profit you actually made, item by item, from your real trades. Kept for good.

Each sale is matched with the earliest units you bought that are still unsold (first in,
first out), so a sale's profit is what it brought in after fees minus what those exact units
cost you, fees included:

- a buy costs unit price * (1 + broker fee): you place a buy order and pay the broker fee
- a sale brings in unit price * (1 - broker fee - sales tax): a sell order pays both
- the fee rates are the ones in force on the day of each trade, so old trades keep old rates

A sale with no earlier buy in your history (you bought the units before your first
screenshot) gets an estimated cost: your average buy price for the item, or your buy order's
price. That part of the profit is shown as estimated, never mixed in silently.

Every item gets a status against the newest trade in your ledger:

- making profit: made money and sold something in the last RECENT_DAYS days
- made profit before: made money, but no sale lately. Markets shift, so worth checking again
- lost money: sales brought in less than the units cost
- cost unknown: sold, but there is no buy price at all yet
- not sold yet: bought, nothing sold so far
"""

from __future__ import annotations

from collections import defaultdict, deque
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from decimal import Decimal

from .ledger import Ledger

RECENT_DAYS = 14
MAKING, BEFORE, LOST, UNKNOWN, UNSOLD = "making profit", "made profit before", "lost money", "cost unknown", "not sold yet"
STATUS_ORDER = [MAKING, BEFORE, LOST, UNKNOWN, UNSOLD]


@dataclass
class Sale:
    time: str
    quantity: int
    income: Decimal                 # after broker fee and sales tax
    cost: Decimal                   # matched units' cost, fees included (estimated part included)
    estimated_units: int            # units whose cost is estimated, not matched with a real buy
    location: str

    @property
    def profit(self) -> Decimal:
        return self.income - self.cost


@dataclass
class ItemProfit:
    item: str
    bought: int = 0
    sold: int = 0
    spent: Decimal = Decimal(0)              # on buys, broker fee included
    income: Decimal = Decimal(0)             # from sales, after fees
    profit: Decimal = Decimal(0)             # matched with real buys
    est_profit: Decimal = Decimal(0)         # sales whose cost is an estimate
    matched_units: int = 0
    estimated_units: int = 0
    unknown_units: int = 0                   # sold, and no cost at all
    stock: int = 0                           # bought and not sold yet
    stock_cost: Decimal = Decimal(0)
    first_trade: str = ""
    last_buy: str = ""
    last_sell: str = ""
    sales: list[Sale] = field(default_factory=list)
    weekly: dict[str, Decimal] = field(default_factory=dict)   # Monday of the week -> profit made that week
    status: str = ""
    days_since_sale: float | None = None

    @property
    def total(self) -> Decimal:
        return self.profit + self.est_profit

    @property
    def margin(self) -> float | None:
        """Profit as a part of what the sold units cost."""
        cost = sum((s.cost for s in self.sales), Decimal(0))
        return float(self.total / cost) if cost else None

    @property
    def avg_buy(self) -> Decimal | None:
        return self.spent / self.bought if self.bought else None

    @property
    def avg_sell(self) -> Decimal | None:
        return self.income / self.sold if self.sold else None


def _monday(t: str) -> str:
    d = datetime.strptime(t[:10], "%Y-%m-%d")
    return (d - timedelta(days=d.weekday())).strftime("%Y-%m-%d")


def item_profits(ledger: Ledger, game: str, include_hidden: bool = False) -> dict:
    """Profit per item from every trade in the ledger. Returns items, totals and weekly totals."""
    hidden = ledger.ignored(game)
    fills = ledger.db.execute("SELECT * FROM fills WHERE game = ? ORDER BY time, CASE side WHEN 'buy' THEN 0 ELSE 1 END,"
                              " id", (game,)).fetchall()
    # Fallback cost for sales made before your first buy: average real buy price, else your buy order.
    avg_buy: dict[str, Decimal] = {}
    qty: dict[str, int] = defaultdict(int)
    tot: dict[str, Decimal] = defaultdict(Decimal)
    for f in fills:
        if f["side"] == "buy":
            qty[f["item"]] += f["quantity"]
            tot[f["item"]] += Decimal(f["total"])
    for item, q in qty.items():
        avg_buy[item] = tot[item] / q
    latest_orders = ledger.db.execute(
        "SELECT item, price FROM order_snapshots WHERE game = ? AND side = 'buy' AND captured_at ="
        " (SELECT MAX(captured_at) FROM order_snapshots WHERE game = ?)", (game, game)).fetchall()
    for o in latest_orders:
        avg_buy.setdefault(o["item"], Decimal(o["price"]))

    items: dict[str, ItemProfit] = {}
    lots: dict[str, deque] = defaultdict(deque)   # [units left, cost per unit with fees]
    fee_cache: dict[str, tuple[Decimal, Decimal]] = {}

    def fees(t: str) -> tuple[Decimal, Decimal]:
        if t[:10] not in fee_cache:
            fee_cache[t[:10]] = ledger.fees_at(game, t[:10])
        return fee_cache[t[:10]]

    for f in fills:
        if f["item"] in hidden and not include_hidden:
            continue
        it = items.setdefault(f["item"], ItemProfit(f["item"], first_trade=f["time"]))
        broker, tax = fees(f["time"])
        q, total = f["quantity"], Decimal(f["total"])
        if f["side"] == "buy":
            cost = total * (1 + broker)
            it.bought += q
            it.spent += cost
            it.last_buy = f["time"]
            lots[f["item"]].append([q, cost / q])
            continue
        income = total * (1 - broker - tax)
        it.sold += q
        it.income += income
        it.last_sell = f["time"]
        left, cost, est_units = q, Decimal(0), 0
        while left and lots[f["item"]]:
            lot = lots[f["item"]][0]
            take = min(left, lot[0])
            cost += take * lot[1]
            lot[0] -= take
            left -= take
            it.matched_units += take
            if not lot[0]:
                lots[f["item"]].popleft()
        matched_cost, matched_q = cost, q - left
        if left:
            fallback = avg_buy.get(f["item"])
            if fallback is not None:
                cost += left * fallback * (1 + broker)
                est_units = left
                it.estimated_units += left
            else:
                it.unknown_units += left
        unit_income = income / q
        if matched_q:
            it.profit += unit_income * matched_q - matched_cost
        if est_units:
            it.est_profit += unit_income * est_units - (cost - matched_cost)
        if left and not est_units:
            # No cost at all: keep the sale for the record, but it adds nothing to profit.
            income_known = unit_income * matched_q
        else:
            income_known = income
        sale = Sale(f["time"], q, income_known, cost, est_units, f["location"])
        it.sales.append(sale)
        week = _monday(f["time"])
        it.weekly[week] = it.weekly.get(week, Decimal(0)) + sale.profit

    newest = fills[-1]["time"] if fills else None
    ref = datetime.strptime(newest, "%Y-%m-%d %H:%M") if newest else None
    for item, it in items.items():
        it.stock = sum(lot[0] for lot in lots[item])
        it.stock_cost = sum((lot[0] * lot[1] for lot in lots[item]), Decimal(0))
        if it.last_sell and ref:
            it.days_since_sale = (ref - datetime.strptime(it.last_sell, "%Y-%m-%d %H:%M")).total_seconds() / 86400
        if not it.sold:
            it.status = UNSOLD
        elif not it.matched_units and not it.estimated_units:
            it.status = UNKNOWN
        elif it.total <= 0:
            it.status = LOST
        elif it.days_since_sale is not None and it.days_since_sale <= RECENT_DAYS:
            it.status = MAKING
        else:
            it.status = BEFORE

    weekly: dict[str, Decimal] = defaultdict(Decimal)
    for it in items.values():
        for w, p in it.weekly.items():
            weekly[w] += p
    last7 = Decimal(0)
    if ref:
        since = (ref - timedelta(days=7)).strftime("%Y-%m-%d %H:%M")
        last7 = sum((s.profit for it in items.values() for s in it.sales if s.time > since), Decimal(0))
    return {
        "items": items,
        "newest": newest,
        "oldest": fills[0]["time"] if fills else None,
        "total": sum((it.total for it in items.values()), Decimal(0)),
        "estimated": sum((it.est_profit for it in items.values()), Decimal(0)),
        "last7": last7,
        "weekly": dict(sorted(weekly.items())),
        "stock_cost": sum((it.stock_cost for it in items.values()), Decimal(0)),
        "by_status": {s: sorted((it for it in items.values() if it.status == s), key=lambda it: -it.total)
                      for s in STATUS_ORDER},
    }
