#!/usr/bin/env python3
"""Historical simulation engine — the broker and market behind `bin/backtest`.

This module is never run directly. It is imported by two callers:

  * `bin/backtest`, which drives the day loop, and
  * `bin/etoro`, which — when `ETORO_SIM_DIR` is set — routes its market-data and
    portfolio commands here instead of to the live API.

That second path is the whole point. The agent under test runs the *same*
`bin/etoro screen` / `indicators` / `quote` / `portfolio` / `cost` commands it runs
live, gets the same JSON shapes back, and constructs the same order body. Nothing in
the prompts has to change for a backtest, so what the agent learns in simulation is
about trading rather than about a simulator.

## The one rule this engine exists to enforce: no lookahead

On simulated day D the agent may see candles strictly **before** D, and the current
price it trades at is D's **open**. D's high, low and close do not exist yet. Fills
happen at D's open; only after the agent's run does `resolve_day` apply D's bar to
open positions, firing stops and targets. Exits therefore surface to the agent on
D+1, exactly as an overnight stop-out does live.

The other lookahead channel is the model itself: an LLM asked to trade June 2024 may
remember June 2024. `bin/backtest` defaults its window to data after the model's
knowledge cutoff for that reason, and refuses to allow WebSearch during a run.
"""

import bisect
import json
import os
import sys
from datetime import datetime, timedelta
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
HISTORY_DIR = Path(os.environ.get("ETORO_HISTORY_DIR") or (REPO / "data" / "history"))

# Costs, as a percentage of *notional* (amount x leverage), derived from the measured
# cost-preview numbers in CLAUDE.md §3 on a $2,000 position:
#
#   BTC cfd  2x : $40.16 entry / $34.84 per night  -> 1.004% / 0.871% of $4,000 notional
#   BTC real 1x : $19.08 entry / $0.00 per night   -> 0.954% / 0%     of $2,000 notional
#   NVDA cfd 2x : $9.34  entry / $0.06 per night   -> 0.234% / 0.0015% of $4,000 notional
#
# Expressing them per notional rather than per margin is what makes them behave like a
# spread: doubling leverage doubles the cost, which is the effect the crypto rule in
# CLAUDE.md §3 exists to price in. Entry cost only, no exit cost — that matches how
# `bin/etoro cost` reports a 5-day hold (entry + 5 x overnight), so the number the agent
# previews before a trade is the number the simulator actually charges it.
COST_MODEL = {
    ("stock", "cfd"):   {"entry_pct": 0.2335, "overnight_pct": 0.0015},
    ("stock", "real"):  {"entry_pct": 0.2335, "overnight_pct": 0.0},
    ("crypto", "cfd"):  {"entry_pct": 1.004,  "overnight_pct": 0.871},
    ("crypto", "real"): {"entry_pct": 0.954,  "overnight_pct": 0.0},
}

# Safety net only. The 15-trading-day time stop in CLAUDE.md §3 is the agent's job and
# stays the agent's job — grading it is part of what the backtest measures. This cap
# just stops a forgotten position from riding out a 12-month run.
MAX_HOLD_DAYS = 40


def die(msg, code=1):
    print(json.dumps({"error": msg}), file=sys.stderr)
    raise SystemExit(code)


def _d(date_str):
    return datetime.strptime(date_str[:10], "%Y-%m-%d").date()


def _iso(date_obj, hour=13, minute=30):
    """A sim date as a UTC timestamp. 13:30Z is the US open, which is where fills land."""
    return f"{date_obj.isoformat()}T{hour:02d}:{minute:02d}:00Z"


# ----------------------------------------------------------------------- history

class History:
    """Per-symbol daily OHLCV, loaded lazily from data/history/{SYMBOL}.json."""

    def __init__(self, directory=HISTORY_DIR):
        self.dir = Path(directory)
        self._cache = {}
        self._index = None

    def index(self):
        """symbol -> metadata, without loading every candle series."""
        if self._index is None:
            path = self.dir / "_index.json"
            if not path.exists():
                die(f"no history cache at {self.dir} — run `bin/backtest fetch` first")
            self._index = json.loads(path.read_text())
        return self._index

    def series(self, symbol):
        """Load a symbol's candles, with a sorted date list alongside for bisecting.

        Slicing by date is the single hottest operation in a run — `screen` alone does it
        four times for each of ~180 symbols, every simulated session. Scanning the full
        1,000-candle series each time turned a 50-session run into minutes of list
        filtering; bisect makes it disappear.
        """
        symbol = symbol.upper()
        if symbol not in self._cache:
            path = self.dir / f"{symbol}.json"
            if not path.exists():
                self._cache[symbol] = None
            else:
                data = json.loads(path.read_text())
                data["_dates"] = [c["d"] for c in data["candles"]]
                self._cache[symbol] = data
        return self._cache[symbol]

    def candles(self, symbol, before=None, through=None):
        """Candles for a symbol. `before` is exclusive, `through` inclusive."""
        series = self.series(symbol)
        if not series:
            return []
        end = len(series["candles"])
        if before:
            end = min(end, bisect.bisect_left(series["_dates"], before))
        if through:
            end = min(end, bisect.bisect_right(series["_dates"], through))
        return series["candles"][:end]

    def candle_on(self, symbol, date_str):
        series = self.series(symbol)
        if not series:
            return None
        i = bisect.bisect_left(series["_dates"], date_str)
        if i < len(series["_dates"]) and series["_dates"][i] == date_str:
            return series["candles"][i]
        return None

    def trading_days(self, start, end, calendar_symbol="SPY"):
        """The simulated session calendar: days the reference equity actually traded.

        Crypto trades weekends and stocks do not, so a union calendar would run empty
        stock sessions. Taking the calendar from a liquid ETF gives real US sessions and
        drops holidays for free — no exchange calendar dependency, no hardcoded holiday
        table that silently rots.
        """
        series = self.series(calendar_symbol)
        if not series:
            index = self.index()
            stocks = [s for s, meta in index.get("symbols", {}).items()
                      if meta.get("asset_class") in ("stock", "etf")]
            if not stocks:
                die("history cache has no stock/ETF series to build a calendar from")
            calendar_symbol = max(stocks, key=lambda s: index["symbols"][s].get("count", 0))
            series = self.series(calendar_symbol)
        return [c["d"] for c in series["candles"] if start <= c["d"] <= end]


# ------------------------------------------------------------------------ broker

class Sim:
    """A simulated eToro demo account positioned at a point in history."""

    def __init__(self, run_dir):
        self.dir = Path(run_dir)
        self.config = json.loads((self.dir / "config.json").read_text())
        self.state = json.loads((self.dir / "state.json").read_text())
        self.history = History(self.config.get("history_dir") or HISTORY_DIR)
        self.data_dir = self.dir / "data"

    # -- persistence ------------------------------------------------------

    @property
    def max_entries_per_day(self):
        # Live dropped from 3 to 2 on 2026-11-29. Runs created before then have no key and
        # keep 3, so re-running them reproduces their recorded results.
        return self.config.get("max_entries_per_day", 3)

    def save(self):
        tmp = self.dir / "state.json.tmp"
        tmp.write_text(json.dumps(self.state, indent=2, default=str) + "\n")
        os.replace(tmp, self.dir / "state.json")

    @staticmethod
    def create(run_dir, config):
        run_dir = Path(run_dir)
        (run_dir / "data").mkdir(parents=True, exist_ok=True)
        (run_dir / "strategy" / "postmortems").mkdir(parents=True, exist_ok=True)
        (run_dir / "logs").mkdir(exist_ok=True)
        (run_dir / "config.json").write_text(json.dumps(config, indent=2) + "\n")
        (run_dir / "state.json").write_text(json.dumps({
            "sim_date": config["start"],
            "cash": config["starting_equity"],
            "starting_equity": config["starting_equity"],
            "next_position_id": 900001,
            "next_order_id": 800001,
            "positions": [],
            "closed": [],
            "entries_by_date": {},
            "pending_grades": [],
            "day_index": 0,
        }, indent=2) + "\n")
        return Sim(run_dir)

    # -- clock ------------------------------------------------------------

    @property
    def date(self):
        return self.state["sim_date"]

    def set_date(self, date_str):
        self.state["sim_date"] = date_str

    def trading_days(self):
        return self.history.trading_days(self.config["start"], self.config["end"],
                                         self.config.get("calendar_symbol", "SPY"))

    # -- market -----------------------------------------------------------

    def asset_class(self, symbol):
        meta = self.history.index().get("symbols", {}).get(symbol.upper(), {})
        return meta.get("asset_class", "stock")

    def cost_group(self, symbol):
        return "crypto" if self.asset_class(symbol) == "crypto" else "stock"

    def instrument_id(self, symbol):
        meta = self.history.index().get("symbols", {}).get(symbol.upper(), {})
        return meta.get("instrument_id")

    def visible(self, symbol):
        """Candles the agent is allowed to see today: everything strictly before now."""
        return self.history.candles(symbol, before=self.date)

    def price(self, symbol):
        """The tradable price right now — the open of today's bar.

        Falls back to the last close when today's bar does not exist (crypto on a US
        holiday, a stock whose series has a gap). A market with no bar today is not
        tradable, so that fallback only ever feeds mark-to-market, never a fill.
        """
        today = self.history.candle_on(symbol, self.date)
        if today:
            return today["o"]
        prior = self.visible(symbol)
        return prior[-1]["c"] if prior else None

    def tradable(self, symbol):
        return self.history.candle_on(symbol, self.date) is not None

    def pct_change(self, symbol, sessions):
        """Return over N prior sessions, measured to the current (open) price."""
        prior = self.visible(symbol)
        now = self.price(symbol)
        if now is None or len(prior) < sessions + 1:
            return None
        then = prior[-sessions]["c"]
        return round((now / then - 1) * 100, 2) if then else None

    # -- accounting -------------------------------------------------------

    def costs_for(self, symbol, settlement):
        return COST_MODEL[(self.cost_group(symbol), settlement)]

    def unrealized(self, pos, rate=None):
        rate = self.price(pos["symbol"]) if rate is None else rate
        if rate is None:
            return 0.0
        direction = 1 if pos["is_buy"] else -1
        return pos["units"] * (rate - pos["open_rate"]) * direction - pos["overnight_paid"]

    def invested(self):
        return sum(p["amount"] for p in self.state["positions"])

    def equity(self):
        return round(self.state["cash"] + self.invested()
                     + sum(self.unrealized(p) for p in self.state["positions"]), 2)

    def portfolio(self):
        """Shaped exactly like `bin/etoro portfolio` against the live API."""
        positions = []
        for pos in self.state["positions"]:
            positions.append({
                "position_id": pos["position_id"],
                "instrument_id": pos["instrument_id"],
                "is_buy": pos["is_buy"],
                "open_rate": pos["open_rate"],
                "amount": pos["amount"],
                "units": round(pos["units"], 6),
                "leverage": pos["leverage"],
                "stop_loss": pos["stop_loss"],
                "take_profit": pos["take_profit"],
                "opened_at": pos["opened_at"],
                "unrealized_pnl": round(self.unrealized(pos), 2),
                # Sim-only additions. The live API has no equivalent, but the agent needs
                # them to apply the 15-session time stop and to trail a stop on a winner
                # without recomputing R from the raw numbers.
                "symbol": pos["symbol"],
                "bars_held": pos["bars_held"],
                "unrealized_r": round(self.unrealized(pos) / (pos["risk_usd"] or 1.0), 2),
            })
        cash = round(self.state["cash"], 2)
        invested = round(self.invested(), 2)
        return {
            "ts": _iso(_d(self.date)),
            "cash": cash,
            "invested": invested,
            "unrealized_pnl": round(sum(p["unrealized_pnl"] for p in positions), 2),
            "equity": self.equity(),
            "open_positions": len(positions),
            "positions": positions,
        }

    # -- orders -----------------------------------------------------------

    def open_position(self, body):
        """Execute an order body. Accepts and validates the *live* order shape from
        CLAUDE.md §4, so practice constructing it transfers to the real write path."""
        if body.get("action") != "open":
            die("order body must have action='open'; use `bin/etoro close` to exit")

        symbol = body.get("symbol")
        if bool(symbol) == bool(body.get("instrumentId")):
            die("provide exactly one of symbol or instrumentId")
        if symbol is None:
            index = self.history.index().get("symbols", {})
            match = [s for s, m in index.items()
                     if m.get("instrument_id") == body["instrumentId"]]
            if not match:
                die(f"instrumentId {body['instrumentId']} is not in the simulated universe")
            symbol = match[0]
        symbol = symbol.upper()

        sized = [k for k in ("amount", "units", "contracts") if body.get(k) is not None]
        if len(sized) != 1:
            die("provide exactly one of amount, units, contracts")
        if sized[0] != "amount":
            die(f"the simulator sizes by amount only; got {sized[0]}")

        transaction = body.get("transaction", "buy")
        if transaction not in ("buy", "sellShort"):
            die("transaction must be 'buy' or 'sellShort'")
        settlement = body.get("settlementType", "cfd")
        if settlement not in ("cfd", "real"):
            die("settlementType must be 'cfd' or 'real'")
        leverage = int(body.get("leverage", 1))
        amount = float(body["amount"])
        is_buy = transaction == "buy"

        if not self.tradable(symbol):
            die(f"{symbol} is not tradable on {self.date} (market shut) — guardrail 1")
        rate = self.price(symbol)
        if rate is None:
            die(f"no price for {symbol} on {self.date}")

        stop = body.get("stopLossRate")
        target = body.get("takeProfitRate")
        if stop is None or target is None:
            die("stopLossRate and takeProfitRate are required on every entry (CLAUDE.md §3)")
        stop, target = float(stop), float(target)
        if is_buy and not (stop < rate < target):
            die(f"long {symbol}: need stop < {rate} < target, got stop={stop} target={target}")
        if not is_buy and not (target < rate < stop):
            die(f"short {symbol}: need target < {rate} < stop, got stop={stop} target={target}")
        # A stop inside the noise is not a stop, and it makes R meaningless as a unit:
        # every outcome divided by a near-zero denominator swamps every other trade in
        # the statistics. CLAUDE.md's default is 8%.
        if abs(rate - stop) / rate < 0.005:
            die(f"stop {stop} is {abs(rate - stop) / rate * 100:.2f}% from {rate} — "
                "too tight to be a real stop; 1R would be meaningless")

        # Guardrails the broker can enforce mechanically. The rest (sector concentration,
        # circuit breaker) stay the agent's job, which is the point — we want to observe
        # whether it honours them.
        if len(self.state["positions"]) >= 8:
            die("position cap reached (8) — guardrail 2")
        if any(p["symbol"] == symbol for p in self.state["positions"]):
            die(f"already holding {symbol} — guardrail 3, one position per instrument")
        entries_today = self.state["entries_by_date"].get(self.date, 0)
        if entries_today >= self.max_entries_per_day:
            die(f"daily entry cap reached ({entries_today}/{self.max_entries_per_day} on "
                f"{self.date}) — guardrail 5")

        notional = amount * leverage
        cost = self.costs_for(symbol, settlement)
        entry_fee = notional * cost["entry_pct"] / 100
        if self.state["cash"] < amount + entry_fee:
            die(f"insufficient cash: need {amount + entry_fee:.2f}, have {self.state['cash']:.2f}")
        equity = self.equity()
        if (self.state["cash"] - amount - entry_fee) < equity * 0.20:
            die("would leave under 20% free margin — guardrail 8")

        units = notional / rate
        position = {
            "position_id": self.state["next_position_id"],
            "order_id": self.state["next_order_id"],
            "symbol": symbol,
            "instrument_id": self.instrument_id(symbol),
            "asset_class": self.asset_class(symbol),
            "is_buy": is_buy,
            "settlement": settlement,
            "leverage": leverage,
            "amount": amount,
            "units": units,
            "open_rate": rate,
            "opened_at": _iso(_d(self.date)),
            "opened_date": self.date,
            "stop_loss": stop,
            "take_profit": target,
            "entry_fee": round(entry_fee, 2),
            "overnight_paid": 0.0,
            "risk_usd": round(units * abs(rate - stop), 2),
            "mae_r": 0.0,
            "mfe_r": 0.0,
            "bars_held": 0,
        }
        self.state["next_position_id"] += 1
        self.state["next_order_id"] += 1
        self.state["cash"] -= amount + entry_fee
        self.state["positions"].append(position)
        self.state["entries_by_date"][self.date] = entries_today + 1
        self.save()
        return {
            "ok": True,
            "position_id": position["position_id"],
            "order_id": position["order_id"],
            "symbol": symbol,
            "instrument_id": position["instrument_id"],
            "filled_at": rate,
            "units": round(units, 6),
            "amount": amount,
            "leverage": leverage,
            "entry_cost_usd": position["entry_fee"],
            "stop_loss": stop,
            "take_profit": target,
            "risk_usd": position["risk_usd"],
            "note": "simulated fill at today's open",
        }

    def close_position(self, position_id, rate=None, reason="manual", when=None):
        position_id = int(position_id)
        found = [p for p in self.state["positions"] if p["position_id"] == position_id]
        if not found:
            die(f"no open position {position_id}")
        pos = found[0]
        rate = self.price(pos["symbol"]) if rate is None else rate
        return self._settle(pos, rate, reason, when or self.date)

    def _settle(self, pos, rate, reason, date_str):
        direction = 1 if pos["is_buy"] else -1
        gross = pos["units"] * (rate - pos["open_rate"]) * direction
        pnl = gross - pos["entry_fee"] - pos["overnight_paid"]
        self.state["cash"] += pos["amount"] + gross - pos["overnight_paid"]
        self.state["positions"] = [p for p in self.state["positions"]
                                   if p["position_id"] != pos["position_id"]]
        risk = pos["risk_usd"] or 1.0
        record = {
            "position_id": pos["position_id"],
            "symbol": pos["symbol"],
            "asset_class": pos["asset_class"],
            "direction": "long" if pos["is_buy"] else "short",
            "opened_at": pos["opened_at"],
            "closed_at": _iso(_d(date_str), 20, 0),
            "closed_date": date_str,
            "entry_rate": pos["open_rate"],
            "exit_rate": round(rate, 6),
            "stop": pos["stop_loss"],
            "target": pos["take_profit"],
            "amount": pos["amount"],
            "leverage": pos["leverage"],
            "risk_r": risk,
            "outcome_usd": round(pnl, 2),
            "outcome_r": round(pnl / risk, 3),
            "fees_usd": round(pos["entry_fee"] + pos["overnight_paid"], 2),
            "exit_reason": reason,
            "hold_days": (_d(date_str) - _d(pos["opened_date"])).days,
            "bars_held": pos["bars_held"],
            "mae_r": round(pos["mae_r"], 3),
            "mfe_r": round(pos["mfe_r"], 3),
        }
        self.state["closed"].append(record)
        self.state["pending_grades"].append(record)
        self.save()
        return record

    def modify_position(self, position_id, stop=None, target=None):
        position_id = int(position_id)
        found = [p for p in self.state["positions"] if p["position_id"] == position_id]
        if not found:
            die(f"no open position {position_id}")
        pos = found[0]
        rate = self.price(pos["symbol"])
        if stop is not None:
            stop = float(stop)
            # Mirrors the live guidance in prompts/midday.md: raising a stop on a winner is
            # usually right, widening one on a loser never is. The simulator refuses the
            # second so a run cannot quietly convert a stop-out into a bigger loss.
            if pos["is_buy"] and stop < pos["stop_loss"]:
                die("never widen a stop on a long — raise it or leave it")
            if not pos["is_buy"] and stop > pos["stop_loss"]:
                die("never widen a stop on a short — lower it or leave it")
            if pos["is_buy"] and stop >= rate:
                die(f"stop {stop} is at or above the current price {rate}")
            if not pos["is_buy"] and stop <= rate:
                die(f"stop {stop} is at or below the current price {rate}")
            pos["stop_loss"] = stop
            # `risk_usd` is deliberately NOT re-based here. R is the risk taken at entry
            # and it is fixed for the life of the trade — that is what makes outcomes
            # comparable across trades, which is the whole basis of CLAUDE.md §7.
            #
            # Re-basing looks reasonable ("R should be what I can still lose") and is a
            # trap: trailing a stop to break-even drives the denominator to ~0, so a flat
            # trade grades as -1.38R with an 86R excursion, and `avg_mfe_r_of_losers`
            # explodes. The weekly review reads that number to decide whether exits are
            # too slow, so the bug would teach the bot to stop trailing winners — the
            # opposite of the intended lesson. Observed on LRCX, 2026-06-05.
        if target is not None:
            pos["take_profit"] = float(target)
        self.save()
        return {"ok": True, "position_id": position_id,
                "stop_loss": pos["stop_loss"], "take_profit": pos["take_profit"],
                "risk_usd": pos["risk_usd"]}

    # -- the bar ----------------------------------------------------------

    def resolve_day(self):
        """Apply today's full bar to every open position, after the agent has traded.

        Order within the bar is unknowable from daily data, so when both the stop and the
        target sit inside the day's range we take the stop. That is the standard
        conservative convention and it biases the backtest against itself, which is the
        only direction of bias worth having.
        """
        date_str = self.date
        exits = []
        for pos in list(self.state["positions"]):
            bar = self.history.candle_on(pos["symbol"], date_str)
            if not bar:
                continue
            pos["bars_held"] += 1
            direction = 1 if pos["is_buy"] else -1
            risk = pos["risk_usd"] or 1.0

            # Excursions in R, for stats.stop_and_exit_quality. Best and worst are taken
            # from the bar's extremes, not its close.
            best = pos["units"] * ((bar["h"] if pos["is_buy"] else bar["l"]) - pos["open_rate"]) * direction
            worst = pos["units"] * ((bar["l"] if pos["is_buy"] else bar["h"]) - pos["open_rate"]) * direction
            pos["mfe_r"] = max(pos["mfe_r"], best / risk)
            pos["mae_r"] = min(pos["mae_r"], worst / risk)

            stop, target = pos["stop_loss"], pos["take_profit"]
            hit = None
            if pos["is_buy"]:
                if bar["o"] <= stop:
                    hit = (bar["o"], "stop_hit")          # gapped through the stop
                elif bar["o"] >= target:
                    hit = (bar["o"], "target_hit")
                elif bar["l"] <= stop:
                    hit = (stop, "stop_hit")
                elif bar["h"] >= target:
                    hit = (target, "target_hit")
            else:
                if bar["o"] >= stop:
                    hit = (bar["o"], "stop_hit")
                elif bar["o"] <= target:
                    hit = (bar["o"], "target_hit")
                elif bar["h"] >= stop:
                    hit = (stop, "stop_hit")
                elif bar["l"] <= target:
                    hit = (target, "target_hit")

            if hit is None and pos["bars_held"] >= MAX_HOLD_DAYS:
                hit = (bar["c"], "time_stop")

            if hit:
                exits.append(self._settle(pos, hit[0], hit[1], date_str))
                continue

            cost = self.costs_for(pos["symbol"], pos["settlement"])
            pos["overnight_paid"] += pos["amount"] * pos["leverage"] * cost["overnight_pct"] / 100

        self.save()
        return exits

    def close_equity(self):
        """Equity marked at today's close — the point on the equity curve."""
        total = self.state["cash"]
        for pos in self.state["positions"]:
            bar = self.history.candle_on(pos["symbol"], self.date)
            rate = bar["c"] if bar else self.price(pos["symbol"])
            total += pos["amount"] + self.unrealized(pos, rate)
        return round(total, 2)


# ------------------------------------------------- bin/etoro command overrides
#
# Each function below stands in for the identically named command in bin/etoro when
# ETORO_SIM_DIR is set. They must emit the same JSON shape as their live counterparts;
# where they do not, the agent would be able to tell it is in a simulation, and the
# backtest would stop measuring the thing we care about.

def _sim():
    run_dir = os.environ.get("ETORO_SIM_DIR")
    if not run_dir:
        die("ETORO_SIM_DIR is not set")
    return Sim(run_dir)


def _emit(obj):
    print(json.dumps(obj, indent=2, default=str))


def sim_screen(args):
    sim = _sim()
    index = sim.history.index().get("symbols", {})
    rows = []
    for symbol, meta in index.items():
        asset_class = meta.get("asset_class", "stock")
        if args.asset_class != "all" and asset_class != args.asset_class:
            continue
        price = sim.price(symbol)
        if price is None:
            continue
        tradable = sim.tradable(symbol)
        if args.tradable_only and not tradable:
            continue
        if args.min_price is not None and price < args.min_price:
            continue
        if args.symbols and symbol.upper() not in {s.upper() for s in args.symbols.split(",")}:
            continue
        rows.append({
            "symbol": symbol,
            "name": meta.get("name"),
            "instrument_id": meta.get("instrument_id"),
            "asset_class": asset_class,
            "price": round(price, 4),
            "daily_pct": sim.pct_change(symbol, 1),
            "weekly_pct": sim.pct_change(symbol, 5),
            "monthly_pct": sim.pct_change(symbol, 21),
            "tradable": tradable,
        })
    key = {"daily": "daily_pct", "weekly": "weekly_pct", "monthly": "monthly_pct",
           "price": "price"}.get(args.sort, args.sort)
    rows.sort(key=lambda r: (r.get(key) is None,
                             -(r.get(key) or 0) if not args.asc else (r.get(key) or 0)))
    _emit({"universe_built_at": _iso(_d(sim.date)), "sorted_by": args.sort,
           "count": len(rows[:args.limit]), "items": rows[:args.limit], "simulated": True})


def sim_rank(args):
    """`bin/etoro rank` as of the simulated date: the same scoring function as live, fed
    the 60 candles before today from the cache instead of 140 API calls."""
    import importlib
    etoro = importlib.import_module("etoro_cli")
    sim = _sim()
    out, scanned = [], 0
    for symbol, meta in sim.history.index().get("symbols", {}).items():
        asset_class = meta.get("asset_class", "stock")
        if asset_class not in ("stock", "etf"):
            continue
        candles = sim.visible(symbol)[-60:]
        if len(candles) < 22:
            continue      # not listed yet at this point in history
        scanned += 1
        shaped = [{"open": c["o"], "high": c["h"], "low": c["l"], "close": c["c"],
                   "volume": c["v"]} for c in candles]
        row = {"symbol": symbol, "instrument_id": meta.get("instrument_id"),
               "asset_class": asset_class, "tradable": sim.tradable(symbol)}
        try:
            scored = etoro.rank_candidate(row, shaped)
        except SystemExit:
            continue
        if scored:
            out.append(scored)
    result = etoro.rank_result(out, scanned, [], args.limit, _iso(_d(sim.date)))
    result["simulated"] = True
    etoro.write_json("rank.json", result)
    _emit(result)


def sim_quote(args):
    sim = _sim()
    out = []
    for symbol in args.symbols:
        symbol = symbol.upper()
        price = sim.price(symbol)
        if price is None:
            die(f"no simulated price for {symbol} on {sim.date}")
        # A one-sided spread taken from the same cost model the fills use.
        half = price * sim.costs_for(symbol, "cfd")["entry_pct"] / 100 / 2
        out.append({
            "symbol": symbol,
            "name": sim.history.index()["symbols"].get(symbol, {}).get("name"),
            "instrument_id": sim.instrument_id(symbol),
            "bid": round(price - half, 4), "ask": round(price + half, 4),
            "last": round(price, 4),
            "daily_pct": sim.pct_change(symbol, 1),
            "weekly_pct": sim.pct_change(symbol, 5),
            "monthly_pct": sim.pct_change(symbol, 21),
            "tradable": sim.tradable(symbol),
        })
    _emit(out)


def sim_candles(args):
    sim = _sim()
    candles = sim.visible(args.symbol)[-args.count:]
    if not candles:
        die(f"no simulated history for {args.symbol} before {sim.date}")
    _emit({"symbol": args.symbol.upper(), "interval": args.interval,
           "candles": candles, "as_of": sim.date, "simulated": True})


def sim_indicators(args):
    import importlib
    etoro = importlib.import_module("etoro_cli")
    sim = _sim()
    symbol = args.symbol.upper()
    # Same window the live command requests. Wilder smoothing has unbounded memory, so
    # feeding 500 candles here and 60 live would put a visible gap between a simulated
    # RSI and the real one.
    candles = sim.visible(symbol)[-max(args.lookback, 60):]
    if len(candles) < 20:
        die(f"only {len(candles)} candles for {symbol} before {sim.date}; need at least 20")
    # Same function the live command uses, fed a historical slice — the indicator maths
    # cannot drift between simulation and production because there is only one copy of it.
    shaped = [{"open": c["o"], "high": c["h"], "low": c["l"], "close": c["c"], "volume": c["v"]}
              for c in candles]
    out = etoro.compute_indicators(shaped)
    out.update({"symbol": symbol, "instrument_id": sim.instrument_id(symbol),
                "tradable": sim.tradable(symbol), "as_of": sim.date, "simulated": True})
    _emit(out)


def sim_cost(args):
    sim = _sim()
    symbol = args.symbol.upper()
    cost = sim.costs_for(symbol, args.settlement)
    notional = args.amount * args.leverage
    entry = notional * cost["entry_pct"] / 100
    nightly = notional * cost["overnight_pct"] / 100
    _emit({
        "symbol": symbol, "settlement": args.settlement, "leverage": args.leverage,
        "amount": args.amount,
        "entry_cost_usd": round(entry, 2),
        "overnight_fee_usd": round(nightly, 2),
        "cost_5day_hold_usd": round(entry + nightly * 5, 2),
        "cost_5day_pct_of_margin": round((entry + nightly * 5) / args.amount * 100, 2),
        "breakdown": {"modelled_from": "CLAUDE.md §3 measured cost table"},
        "simulated": True,
    })


def sim_portfolio(args):
    _emit(_sim().portfolio())


def sim_history(args):
    sim = _sim()
    since = args.since or (_d(sim.date) - timedelta(days=30)).isoformat()
    rows = [c for c in sim.state["closed"] if c["closed_date"] >= since][-args.limit:]
    _emit({"since": since, "count": len(rows), "trades": rows})


def sim_order(args):
    """The simulated stand-in for MCP execute-write on the demo orders route."""
    try:
        body = json.loads(args.json)
    except ValueError:
        die("argument must be valid JSON — the same order body CLAUDE.md §4 documents")
    _emit(_sim().open_position(body))


def sim_close(args):
    sim = _sim()
    record = sim.close_position(args.position_id, reason=args.reason)
    _emit({"ok": True, **record})


def sim_modify(args):
    _emit(_sim().modify_position(args.position_id, args.stop, args.target))


def sim_snapshot(args):
    import importlib
    etoro = importlib.import_module("etoro_cli")
    sim = _sim()
    port = sim.portfolio()
    etoro.write_json("portfolio.json", port)
    theses = etoro.latest_trades()
    joined = []
    for pos in port["positions"]:
        trade = theses.get(pos["position_id"], {})
        joined.append({**pos, **{k: trade.get(k) for k in
                                 ("symbol", "setup", "signals", "thesis", "invalidation",
                                  "conviction", "target", "stop", "risk_r", "opened_at",
                                  "expected_hold_days", "rules_applied")}})
        # A run that crashed mid-cycle can leave a position with no recorded thesis. Fall
        # back to the broker's own record so the agent still knows what it is holding.
        if not joined[-1].get("symbol"):
            live = [p for p in sim.state["positions"]
                    if p["position_id"] == pos["position_id"]]
            if live:
                joined[-1]["symbol"] = live[0]["symbol"]
    etoro.write_json("positions.json", {"ts": port["ts"], "positions": joined})
    if not getattr(args, "no_equity", False):
        etoro.append_jsonl("equity.jsonl", {
            "ts": port["ts"], "equity": port["equity"], "cash": port["cash"],
            "unrealized_pnl": port["unrealized_pnl"], "open_positions": port["open_positions"],
        })
    _emit({"ok": True, "equity": port["equity"], "open_positions": port["open_positions"]})


def sim_mark(args):
    import importlib
    etoro = importlib.import_module("etoro_cli")
    sim = _sim()
    marked = 0
    for pos in sim.state["positions"]:
        risk = pos["risk_usd"] or 1.0
        pnl = sim.unrealized(pos)
        etoro.append_jsonl("excursions.jsonl", {
            "ts": _iso(_d(sim.date)),
            "position_id": pos["position_id"],
            "symbol": pos["symbol"],
            "rate": sim.price(pos["symbol"]),
            "pnl_usd": round(pnl, 2),
            "pnl_pct": round(pnl / pos["amount"] * 100, 2) if pos["amount"] else None,
            "pnl_r": round(pnl / risk, 3),
        })
        marked += 1
    _emit({"ok": True, "marked": marked})


def sim_benchmark(args):
    import importlib
    etoro = importlib.import_module("etoro_cli")
    sim = _sim()
    prices = {}
    for symbol in ("SPY", "QQQ", "BTC"):
        price = sim.price(symbol)
        if price is not None:
            prices[symbol] = round(price, 4)
    etoro.append_jsonl("benchmark.jsonl", {"ts": _iso(_d(sim.date)), "prices": prices})
    _emit({"ok": True, "prices": prices})


def sim_universe(args):
    sim = _sim()
    index = sim.history.index().get("symbols", {})
    by_class = {}
    for meta in index.values():
        by_class[meta.get("asset_class", "stock")] = by_class.get(meta.get("asset_class", "stock"), 0) + 1
    _emit({"built_at": _iso(_d(sim.date)), "count": len(index), "by_class": by_class,
           "missing": [], "tradable_now": sum(1 for s in index if sim.tradable(s)),
           "simulated": True})


OVERRIDES = {
    "screen": sim_screen,
    "rank": sim_rank,
    "quote": sim_quote,
    "candles": sim_candles,
    "indicators": sim_indicators,
    "cost": sim_cost,
    "portfolio": sim_portfolio,
    "history": sim_history,
    "snapshot": sim_snapshot,
    "mark": sim_mark,
    "benchmark": sim_benchmark,
    "universe": sim_universe,
    "order": sim_order,
    "close": sim_close,
    "modify": sim_modify,
}


def command(name):
    """The sim handler for a bin/etoro subcommand, or None to use the live one.

    Everything not listed in OVERRIDES — record-trade, log-event, journal, stats,
    run-start, run-end — already writes through ETORO_DATA_DIR and needs no simulated
    counterpart. Those are the commands that produce the learning corpus, so the
    corpus is built by exactly the same code in a backtest as in production.
    """
    return OVERRIDES.get(name)
