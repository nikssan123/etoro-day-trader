# Cycle: simulated session (backtest)

One cycle, one simulated trading day, at the open. It does everything the live
`premarket`, `open` and `close` cycles do, because there is no later cycle today — the next
thing that happens after you finish is tomorrow's bar.

> **Forcing function — it applies here exactly as it does live:**
> If fewer than 5 positions are open and free margin allows, you **MUST** open the
> top-ranked candidate from `bin/etoro rank` before this run ends. "Nothing looked good
> enough" is not a reason. Take the best unvetoed candidate; uncertainty is priced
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

### 3. Manage what you hold — mechanically (CLAUDE.md §3b)
`bin/etoro portfolio` and `data/positions.json`. For each open position run
`bin/etoro indicators <SYMBOL>`; it reflects **yesterday's close**. Then:

- **Trend exit** — if `last` is below `sma50`, close it now, at today's open:
  `bin/etoro close <position_id> --reason trend_break`.
- **Max hold** — held 60 sessions (`bars_held` in the portfolio output): close it with
  `--reason time_stop`.
- **Otherwise hold.** Do not close a position because its thesis looks invalidated or to
  lock in a gain, and do not move its stop. The −8% stop and the +40% backstop target are
  handled by the simulator overnight.

Record every exit immediately, same fields as step 1. `thesis_correct` is still graded
against the `invalidation` you wrote at entry — it just no longer triggers the exit.

### 4. Then enter — take the ranking, veto only with a reason (CLAUDE.md §3a)
```bash
bin/etoro rank --limit 15        # above SMA20, by 21-session return, as of yesterday's close
bin/etoro cost REGN --settlement cfd --leverage 2
bin/etoro order '{"action": "open", ...}'
```
- **Take candidates in rank order.** Skip one only for a named reason you can see in the
  data or the rules: a §5 guardrail, the cost gate, an `established` rule, or — among names
  within ~2 points of `ret21_pct` — prefer `rsi_60_70: true`. WebSearch is disabled here, so
  the live earnings/news veto is not available; do not invent one from memory. "Too
  extended" is not a veto. Log every skip as `--type skip` with its reason.
- Stocks and ETFs only: `cfd` at leverage 2, 2% of equity. Crypto fails the cost gate.
- Stop and target are **prices** and both are required: use `stop` (−8%, or 1.5×ATR14 if
  wider) and `backstop_target` (+40%) from the rank output, re-based on today's open if it
  gapped (`bin/etoro quote`).
- Run `bin/etoro cost` first and compute `cost_r = entry_cost_usd × 2 ÷ risk_r`
  (CLAUDE.md §3). Skip above 0.15R and log why.
- Max 2 entries per session, max 8 positions, one position per symbol, no more than 25%
  of equity in one sector, at least 20% free margin. The simulator enforces the first
  four and will tell you which guardrail it rejected an order on.

### 5. Record every entry, immediately
The full tag set from CLAUDE.md §7: `setup` (one of `breakout`, `pullback`, `momentum`,
`mean_reversion`, `catalyst`), `signals` from the closed vocabulary in §7 (including the
`rank_top3` / `rank_4_10` / `rank_gt_10` origin tag), `thesis`, `invalidation`,
`conviction` 1–5, `expected_hold_days`, `expected_move_pct`, `entry_rate`, `stop`,
`target`, `risk_r`, `rules_applied`.

**Use only the tag spellings in the §7 table.** `above_sma50` and `price_above_sma50`
are two cohorts of one instead of one cohort of two, and cohorts of one are what stop the
statistics ever reaching a tier that can change behaviour.

`conviction` is mandatory and must mean something — it is what makes it possible to find
out later whether your confidence is calibrated or noise.

### 6. Log the session
`bin/etoro log-event` for each entry, exit and skip. A skip names the guardrail that
caused it.

## Finish with

Two or three sentences: what you closed and why, what you opened and the one-line thesis,
and the single thing you are watching tomorrow. Keep it short — it is read by a human
scanning 60 of these, not by the next session.
