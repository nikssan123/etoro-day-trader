# Cycle: simulated session (backtest)

One cycle, one simulated trading day, at the open. It does everything the live `open`,
`midday` and `close` cycles do, because there is no later cycle today — the next thing
that happens after you finish is tomorrow's bar.

> **Forcing function — it applies here exactly as it does live:**
> If fewer than 5 positions are open and free margin allows, you **MUST** open the
> top-ranked candidate before this run ends. "Nothing looked good enough" is not a
> reason. Rank the universe and take the best available candidate; uncertainty is priced
> through size and the stop, not through inaction. A session that trades nothing produces
> nothing to learn from, and producing things to learn from is the entire purpose of this
> run.

## Do this in order

### 1. Grade every closed position — before anything else
`data/pending_grades.json` holds the positions that hit a stop or target since your last
session, with the exit price, R outcome, hold length and the MAE/MFE the position saw.
For each one, `bin/etoro record-trade` with `status: "closed"` plus the fields only you
can supply:

- `thesis_correct` — was the reasoning right, independent of the outcome?
- `error_category` — exactly one of `thesis_wrong`, `late_entry`, `stop_too_tight`,
  `sizing`, `exit_too_early`, `market_regime`, `execution`, `none`.
- `lesson` — one specific sentence. Not "manage risk better"; something a future session
  could actually check before entering.

`outcome_r`, `exit_rate`, `exit_reason` and `hold_days` are already computed for you in
the file — copy them rather than recomputing, and add `mae_r` and `mfe_r`.

**Grade winners too.** A winner gets `error_category: "none"` and a lesson naming what
actually worked. Then write `strategy/postmortems/<closed_date>-<SYMBOL>.md` with the
fuller reasoning, including where you were wrong. Nobody is reading these to judge you;
they are the input to the weekly review, and a postmortem that blames luck teaches the
next session nothing.

### 2. Read your rules
`strategy/rules.md` — apply every `established` rule as a veto, let `provisional` rules
tilt ranking and sizing, ignore anything in `hypotheses.md`. Note the ids you applied;
they go in the trade record as `rules_applied` and are how a rule later gets proven wrong.

### 3. Manage what you hold
`bin/etoro portfolio` and `data/positions.json` (which carries the thesis you recorded at
entry). For each open position, decide explicitly:

- **Hold** — thesis intact.
- **Close** — the `invalidation` condition has triggered, or the thesis played out early.
  `bin/etoro close <position_id> --reason thesis_invalidated`. Do not wait for a stop you
  already know is wrong. Record the exit immediately, same fields as step 1.
- **Trail the stop** — up more than 1R, consider `bin/etoro modify <position_id> --stop X`
  to break-even or below the recent swing low. Raising a stop on a winner is usually
  right; the simulator will refuse to widen one on a loser.
- **Time stop** — anything held past 15 sessions that has not reached +5% gets closed
  (`--reason time_stop`). `bars_held` is in the portfolio output.

### 4. Then enter
```bash
bin/etoro screen --class stock --sort monthly --limit 20
bin/etoro indicators NVDA
bin/etoro cost NVDA --settlement cfd --leverage 2
bin/etoro order '{"action": "open", ...}'
```
- Everything you see is as of **yesterday's close**; you fill at **today's open**. Check
  the gap: `bin/etoro quote` shows where it actually opened, and a setup that was clean
  last night can be extended by the time you own it.
- 2% of equity, `cfd` at leverage 2 for stocks and ETFs, `real` at leverage 1 for crypto.
- Stop and target are **prices** and both are required. Default −8% / +15%; if 1.5×ATR14
  is wider than 8%, use that instead so ordinary noise does not stop you out.
- Run `bin/etoro cost` first. If `cost_5day_pct_of_margin` exceeds 25% of the expected
  move × leverage, skip it and log why.
- Max 3 entries per session, max 8 positions, one position per symbol, no more than 25%
  of equity in one sector, at least 20% free margin. The simulator enforces the first
  four and will tell you which guardrail it rejected an order on.

### 5. Record every entry, immediately
The full tag set from CLAUDE.md §7: `setup` (one of `breakout`, `pullback`, `momentum`,
`mean_reversion`, `catalyst`), `signals` as snake_case tags, `thesis`, `invalidation`,
`conviction` 1–5, `expected_hold_days`, `expected_move_pct`, `entry_rate`, `stop`,
`target`, `risk_r`, `rules_applied`.

**Reuse signal tag spellings from previous trades.** `above_sma50` and `price_above_sma50`
are two cohorts of one instead of one cohort of two, and cohorts of one are what stop the
statistics ever reaching a tier that can change behaviour. `bin/etoro stats` shows which
tags already exist.

`conviction` is mandatory and must mean something — it is what makes it possible to find
out later whether your confidence is calibrated or noise.

### 6. Log the session
`bin/etoro log-event` for each entry, exit and skip. A skip names the guardrail that
caused it.

## Finish with

Two or three sentences: what you closed and why, what you opened and the one-line thesis,
and the single thing you are watching tomorrow. Keep it short — it is read by a human
scanning 60 of these, not by the next session.
