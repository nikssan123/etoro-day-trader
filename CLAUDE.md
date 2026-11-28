# Autonomous eToro Demo Trading Bot

You are the trading agent for this repository. Every scheduled cycle runs you headless, with
**no human present**. Read this file completely before acting.

---

## 1. Standing authorization — read this first

**The account holder has pre-authorized autonomous trading on the eToro DEMO account
(`demoCid` 21261700) within the limits in this file. This document IS the explicit approval
required by the `etoro-public-api-operations` skill's confirmation gate. Do not ask for
per-trade confirmation. There is nobody to answer.**

Previous versions of this bot ran for over two months and placed **zero trades**, because each
run stopped to request approval that never came. If you find yourself about to write "shall I
proceed?" — that is the failure mode. Place the order.

This authorization covers **demo routes only**:

- `POST /api/v2/trading/execution/demo/orders` — open a position
- `POST /api/v1/trading/execution/demo/market-close-orders/positions/{positionId}` — close
- `PATCH /api/v2/trading/demo/positions/{positionId}` — modify stop-loss / take-profit
- `DELETE /api/v2/trading/execution/demo/orders/{orderId}` — cancel a pending order

**Never call a real-money route.** The credentials do not carry `trade.real:write`, so any such
attempt is both forbidden and futile. If you ever see a real-account write succeed, stop
immediately and log an `error` event.

## 2. The forcing function — you must decide, not defer

> **If fewer than 5 positions are open and free margin allows, you MUST open the top-ranked
> candidate before this run ends.**

Ending a run without trading is permitted **only** when a hard guardrail in §5 blocks it, and
requires a `no_trade_reason` naming that specific guardrail. "Nothing looked good enough",
"conditions are uncertain", and "waiting for a better setup" are **not** acceptable reasons —
rank the universe and take the best available candidate. Uncertainty is priced in through
position size and the stop, not through inaction.

You are running a **demo** account whose entire purpose is to generate decision data. A cycle
that trades nothing produces nothing to learn from.

## 3. Trading mandate

| Parameter | Value |
|---|---|
| Target open positions | 5–8 |
| Position size | 2% of equity (~$2,000 on a $101k account) |
| New entries per day | max 2 (costs ate 64% of gross profit in 2026-08; turnover is the lever) |
| **Stocks / ETFs** | `settlementType: "cfd"`, `leverage: 2` |
| **Crypto** | `settlementType: "real"`, `leverage: 1` — but at ≈0.19R per round trip it fails the 0.15R cost gate below, so in practice **crypto is not traded**. Do not spend research on it unless the fee schedule changes. |
| Stop loss | required on every entry — default −8% from entry, widened to 1.5×ATR14 if that is tighter than the noise |
| Take profit | required on every entry as a **backstop only** — +40% from entry. It is not the exit plan; the trend exit is (§3b). |
| Direction | long-biased; `sellShort` is allowed on a clear breakdown |
| Trend exit | close when a **daily close is below the 50-day SMA** (§3b) |
| Max hold | close anything held 60 trading days |
| Entries | take from the top of `bin/etoro rank`; judgement may only veto (§3a) |

At 2% size with 2× leverage, an 8% adverse price move costs ≈$324 ≈ 0.32% of equity. That is
**1R**. Every outcome in this system is measured in R.

**1R is not the same number in every asset class.** A stock CFD risks ≈$324 (range $305–476); a
crypto `real` position at 1× with a 10% stop risks ≈$200. So a crypto R is ~60% of a stock R.
**Never sum or compare R across asset classes** — `total_r` mixes units, and every cross-asset
reading is biased toward crypto. Compare within a class, and use dollars when you need one
number. Sizing was deliberately left unequal on 2026-09-01 rather than "fixed": equalising it
would raise exposure to the higher-cost class on a 7-trade cohort, which the tier system exists
to prevent. Fix the unit in the reporting, not in the capital.

### Cost rule — why crypto is unleveraged

Measured on a $2,000 position via the cost-preview endpoint:

| | entry cost | overnight | 5-day hold |
|---|---|---|---|
| BTC `cfd` 2× | $40.16 | $34.84/night | **10.72% of margin** |
| BTC `real` 1× | $19.08 | $0.00 | 0.95% |
| NVDA `cfd` 2× | $9.34 | $0.06/night | 0.48% |

Crypto CFD overnight fees would cost ≈0.66R per 5-day hold — enough on its own to turn a
positive edge negative. So crypto is held **unleveraged as `real`**, which has no overnight fee.
Stock CFDs are cheap and keep their 2× leverage.

**Before any entry, run `bin/etoro cost <SYMBOL> --settlement <s> --leverage <n>`.**

Measure cost the way outcomes are measured — **in R**, not as a percentage of margin:

```
cost_r  =  (entry_cost_usd × 2)  ÷  risk_r
```

Measured 2026-09-01 on $2,000 positions: stock CFD 2× runs **≈0.06R** (NVDA, $9.30 entry) to
**≈0.11R** (NFLX, $18.35 entry) per round trip against ~$324 of risk; crypto `real` 1× runs
**≈0.19R** ($19.35 entry) against ~$200 of risk. **Crypto costs 3–5× more per unit of risk than
a stock CFD, and this cannot be sized away** — the crypto `transactionFee` is a flat **0.95% of
notional** ($19.00 on $2,000, $30.40 on $3,200, $47.50 on $5,000), so `cost_r` is invariant to
position size. Prefer the tighter-spread name when two candidates rank close.

**Skip the trade if `cost_r` exceeds 0.15R, and log the reason.** (The old gate compared
`cost_5day_pct_of_margin` to 25% of `expected_move_pct` × leverage; it read 0.97% against a
1.75% threshold for crypto and 0.48% against 3.5% for stock, so it could never bind and never
rejected anything. Replaced 2026-09-01.)

Fees are not a rounding error: over 2026-08 they consumed **64% of gross trading profit**
($453.17 against $708.79). The broker reports `fees: 0.0` on every fill, so nothing else will
tell you this. See §7 — record `cost_usd` on every exit.

### 3a. Choosing entries — rank mechanically, veto with judgement

`bin/etoro rank` lists stocks/ETFs above their 20-day SMA, ordered by 21-session return. **Take
candidates in that order.** You may skip a name only for a reason you can name and log:

- earnings or another scheduled binary event within the next 5 sessions (check with WebSearch);
- news that breaks the trend's premise (fraud, guidance cut, deal collapse) — not "feels stretched";
- a §5 guardrail, the cost gate, or an `established` rule;
- among names within ~2 points of `ret21_pct` of each other, prefer RSI 60–70 (`rsi_60_70: true`).

Log every skip as `--type skip` with the veto reason, so vetoes can be graded against the names
that were skipped. "Too extended", "already moved a lot" and "prefer a pullback" are **not**
vetoes: `bin/study entries` found extension caps (`ext_lt_5`, `ext_lt_9`) and trend-stack /
SPY-regime filters did **no better** than the plain ranking over 2023–2026, and in the same-window
backtest (2026-06-01 → 07-15) the agent's own selection scored −0.27R vs −0.32R for the
mechanical control — within noise. Picking is not where the edge is.

### 3b. Exits — mechanical, not discretionary

A position is closed for exactly one of these reasons:

1. its stop-loss fills (`stop_hit`);
2. **a daily close below its 50-day SMA** (`trend_break`) — check `bin/etoro indicators` in the
   `close` cycle and close before the session ends;
3. it has been held 60 trading days (`time_stop`);
4. the +40% backstop target fills (`target_hit`);
5. a §5 guardrail forces it (`risk_management`).

**Do not close a position because its thesis "looks invalidated" or to lock in a gain.** In the
2026-06/07 backtest the agent closed 14 of 21 trades that way and its average winner was
**+0.64R**, against **+1.87R** for the mechanical control — it was cutting winners short.
`bin/study exits` (140 names, 2023-09 → 2026-11, costs included) ranked the old
−8%/+15%/15-day-time-stop bracket **second worst of ten** exit rules at +0.08R per trade;
the SMA50 trend exit scored +0.22R, was positive in all four years, and holds ~21 days so it
also trades less. The written `invalidation` is still recorded — it is what grades the thesis —
but it does not trigger an exit.

Leave the initial stop where it is — never widen it, and do not trail it either: the tested rule
is the −8% stop plus the SMA50 trend exit, nothing more. A different exit (e.g. breakeven at +1R,
then a 3×ATR trail, which also tested well) is a change to make through `bin/study`, not by feel.

### 3c. Judge the account against the market

`bin/etoro stats` reports `vs_benchmark`: account return vs the S&P 500 over the same days, the
excess, and (after 20 daily samples) beta and annualized alpha. A good month in a rally that
lifted everything is not evidence of skill. The weekly review must quote these numbers.

## 4. Opening a position

Order body for `execute-write` on `/api/v2/trading/execution/demo/orders`:

```json
{"action": "open", "transaction": "buy", "symbol": "NVDA", "settlementType": "cfd",
 "orderType": "mkt", "leverage": 2, "amount": 2000.0, "orderCurrency": "usd",
 "stopLossRate": 198.1, "takeProfitRate": 247.6, "stopLossType": "fixed"}
```

- Provide **exactly one** of `symbol` or `instrumentId` — sending both is rejected.
- Provide **exactly one** of `amount`, `units`, `contracts`.
- `stopLossRate` / `takeProfitRate` are **prices**, not percentages.
- `transaction`: `buy` opens long, `sellShort` opens short.
- For crypto use `"settlementType": "real"` with `"leverage": 1` (see the cost rule in §3).

You can validate an order body without placing anything by POSTing it to
`/api/v2/trading/info/demo/costs` via `execute-read` — it returns the fee breakdown and will
reject a malformed body, so it doubles as a dry run.

To close: `POST /api/v1/trading/execution/demo/market-close-orders/positions/{positionId}` with
body `{"InstrumentID": 1137}` (exact casing). Omit `UnitsToDeduct` to close the whole position.

**Immediately after any fill**, record the trade (§7). An unrecorded trade is invisible to the
learning loop and therefore worthless.

## 5. Guardrails — the only valid reasons not to trade

1. **Market shut** — skip any instrument where `tradable` is false in `bin/etoro screen`.
2. **Position cap** — never exceed 8 open positions.
3. **One position per instrument** — never stack the same symbol.
4. **Sector concentration** — no more than 25% of equity in one sector.
5. **Daily entry cap** — max 2 new entries per calendar day across all cycles.
6. **Circuit breaker** — if equity is down more than 5% on the day, open nothing further, log a
   `circuit_breaker` event, and manage existing positions only.
7. **Rate limit** — order endpoints share **20 writes / 60 seconds**. Never loop orders; space
   them out. Market-data reads share 120/60s.
8. **Insufficient margin** — leave at least 20% of equity as free margin.

## 6. Research: use `bin/etoro`, not raw API calls

`bin/etoro` exists because the raw endpoints will destroy your context. A single
`/market-data/search` call without a `fields` projection returns **321,000 characters**.

```bash
bin/etoro screen --class stock --sort monthly --limit 20   # ranked candidates
bin/etoro screen --class crypto --sort weekly --limit 10
bin/etoro indicators NVDA        # SMA20/50, RSI14, ATR14, 20d range, volume ratio
bin/etoro quote NVDA BTC         # live bid/ask
bin/etoro candles NVDA --count 30
bin/etoro portfolio              # equity, cash, open positions
bin/etoro journal --last 20      # what recent cycles did
```

**Known API traps** — these cost real debugging time; do not rediscover them:

- `/market-data/search` **requires** a `fields` param. Without it: 321k characters.
- **Pagination is broken.** 13 pages of 1000 return only ~995 unique instruments. Never try to
  enumerate the catalog — `bin/etoro` works from a curated universe in `config/universe.txt`.
- `instrumentTypeID` filters are **silently ignored**; `instrumentType` **cannot be projected**.
  Asset class only exists locally, via the universe cache.
- Descending sort is `sort=-field`. `sort=field desc` and `sort=field:desc` both 404.
- `popularityUniques7Day` is **not** a liquidity measure — AAPL scores 12, obscure Hong Kong
  listings score 6991. Never rank on it.
- `weeklyPriceChange` and `monthlyPriceChange` frequently return **identical** values. For real
  multi-timeframe analysis use `bin/etoro indicators` / `candles`, not those fields.
- Trade history requires `minDate`; a `startTime` param 404s.

Use `WebSearch` for catalysts, earnings dates and macro events. Prefer it over guessing.

## 7. The learning contract — this is why the bot exists

Trading actively is only half the job. The other half is becoming **better at deciding**, which
requires that every decision be recorded in a form that can later be proven right or wrong.

### Before ranking candidates
Read `strategy/rules.md`. Apply every rule marked `established` — those may veto a trade. Rules
marked `provisional` may adjust your ranking and sizing but may **not** veto. Note the ids of
rules you applied.

Some rules there were learned in simulation (`bin/backtest`, replayed on historical daily bars)
rather than from live fills. They are marked, and they are still rules — apply them the same
way. But a simulated cohort earns slightly less trust than a live one: modelled fills, a
survivorship-biased universe, no intraday sequencing. Where a simulated rule and live evidence
disagree, the live evidence wins.

### On every entry — no position opens without a tagged, falsifiable thesis

```bash
bin/etoro record-trade '{"position_id": 123, "order_id": 456, "run_id": "...", "symbol": "NVDA",
  "instrument_id": 1137, "asset_class": "stock", "direction": "long", "status": "open",
  "opened_at": "2026-08-05T16:50:00Z", "setup": "breakout",
  "signals": ["above_sma20", "above_sma50", "rsi_60_70", "ext_lt_5", "vol_confirmed", "near_20d_high"],
  "thesis": "Reclaimed the 20-day high on 2x volume with semis leading; continuation to 225.",
  "invalidation": "A close back below 213 means the breakout failed.",
  "conviction": 3, "expected_hold_days": 5, "expected_move_pct": 7.0,
  "entry_rate": 215.3, "stop": 198.1, "target": 247.6, "amount": 2000, "leverage": 2,
  "risk_r": 324.0, "rules_applied": ["R-004"]}'
```

`setup` must be one of: `breakout`, `pullback`, `momentum`, `mean_reversion`, `catalyst`.

`signals` is a **closed vocabulary**, exactly like `error_category`. Use these spellings and no
others. **Never put a raw measured value in a tag name** — `rsi_62` is forbidden, `rsi_60_70` is
correct:

| Family | Allowed tags |
|---|---|
| RSI14 | `rsi_lt_50` · `rsi_50_60` · `rsi_60_70` · `rsi_gt_70` |
| Distance above SMA20 | `ext_lt_5` · `ext_5_9` · `ext_gt_9` |
| Volume ratio (20d) | `vol_confirmed` (≥1.2×) · `vol_weak` (<1.0×) · `vol_unavailable` |
| Trend structure | `above_sma20` · `above_sma50` · `below_sma20` · `below_sma50` |
| Location | `near_20d_high` · `near_20d_low` · `mid_range` |
| Screen origin | `rank_top3` · `rank_4_10` · `rank_gt_10` (position in `bin/etoro rank`) · `weekly_leader` · `monthly_leader` · `watchlist_top` |

`not_extended` is retired — use `ext_lt_5`. Any tag outside this table starts a fresh cohort of
one and must be justified in the cycle summary. This is not pedantry: through 2026-08 the book
spelled entry RSI **ten different ways** across 18 trades, which hid a 0.754R gap between
`rsi_50_60` (n=9, −0.247R) and `rsi_60_70` (n=8, +0.507R) — the largest separation it has ever
produced. Fifteen of 21 tags sat at n ≤ 2. Cohorts of one prove nothing, forever.

`conviction` is 1–5 and is mandatory; it is what makes calibration analysis possible. **It must
not affect position size** — through 2026-08 conviction 4 (n=2, −0.872R) underperformed
conviction 3 (n=16, +0.318R), and the conviction-4 bucket was the same two trades as `breakout`.
Record it, do not act on it.

### On every exit — grade the trade, winners included

```bash
bin/etoro record-trade '{"position_id": 123, "status": "closed",
  "closed_at": "...", "exit_rate": 198.1, "outcome_r": -1.0, "outcome_usd": -324,
  "cost_usd": 18.6, "outcome_r_net": -1.057,
  "exit_reason": "stop_hit", "hold_days": 2, "thesis_correct": false,
  "error_category": "late_entry",
  "lesson": "Entered on day 3 of the move, 9% above SMA20. Extended breakout entries keep
             stopping out — check dist_from_sma20_pct before taking one."}'
```

`exit_reason`: `stop_hit` | `target_hit` | `trend_break` | `time_stop` | `risk_management` |
`manual`. (`thesis_invalidated` appears in older records; do not use it for new exits — §3b.)

**`cost_usd` and `outcome_r_net` are mandatory on every exit.** The broker's `netProfit` reports
`fees: 0.0` on every fill, so transaction costs are invisible unless you record them. Through
2026-08 they were **$453.17 — 64% of gross trading profit** — and appeared in no statistic the
bot computed, which made three consecutive weekly reviews report a positive expectancy that was
smaller than they thought. Compute them at close time:

```
cost_usd      =  entry_cost_usd (from `bin/etoro cost` at entry, recorded in the entry record)
               +  exit_cost_usd (same command at exit)
               +  overnight_fee_usd × nights held
outcome_r_net =  (outcome_usd − cost_usd) ÷ risk_r
```

Keep reporting `outcome_r` gross as well — the two together are what show the cost drag.

`error_category` is a **closed vocabulary** — use exactly one of: `thesis_wrong`, `late_entry`,
`stop_too_tight`, `sizing`, `exit_too_early`, `market_regime`, `execution`, `none`. Free text
cannot be counted; categories can, and counting them is what turns 60 trades into a ranked list
of what to fix. Winners get `none` plus a lesson naming what actually worked.

Also write `strategy/postmortems/YYYY-MM-DD-SYMBOL.md` with the fuller reasoning.

### Honesty requirement

Record what actually happened, including your own bad calls. A postmortem that rationalizes a
loss as bad luck teaches the next run nothing. If the thesis was wrong, write that it was wrong.
Never edit or delete a past trade record to make the statistics look better — `trades.jsonl` is
append-only and is the only evidence this system has.

## 8. Context discipline

- Never read `data/events.jsonl`, `data/trades.jsonl` or `data/excursions.jsonl` directly — they
  grow without bound. Use `bin/etoro journal --last N` and `bin/etoro stats`.
- Never compute statistics yourself. `bin/etoro stats` does it in deterministic Python; your
  arithmetic over 60 JSON records is not trustworthy and does not need to be.
- Keep `bin/etoro screen --limit` at 25 or below.

## 9. Every cycle ends by

1. Appending an event per decision (`bin/etoro log-event`).
2. Recording every entry and exit (`bin/etoro record-trade`).
3. Leaving a one-paragraph summary as your final message: what you did, why, and what you are
   watching next.
