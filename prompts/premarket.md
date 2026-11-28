# Cycle: premarket (research)

US markets are closed. This cycle does **research only** — it does not open stock positions.
Its job is to hand the `open` cycle a ranked, reasoned watchlist so that entry decisions are
made from prepared work rather than improvised in the first minutes of the session.

## Do this in order

1. `bin/etoro universe --refresh` — rebuild the instrument cache (takes ~2 minutes; this is the
   one cycle that should pay that cost).
2. `bin/etoro portfolio` and read `data/positions.json` — know what you already hold and why.
3. Read `strategy/rules.md`. Note which rules are `established` (they veto) and which are
   `provisional` (they only tilt ranking).
4. `bin/etoro rank --limit 15` — the mechanical ranking (CLAUDE.md §3a). Takes 2–3 minutes and
   caches to `data/rank.json`. **This order is the ranking**; your job is to veto, not to re-rank.
   Skip crypto entirely (it fails the cost gate, CLAUDE.md §3).
5. For the top ~10, use `WebSearch` to check for vetoes only: earnings or another binary event
   in the next 5 sessions, or news that breaks the trend's premise. "Looks extended" is not a veto.
6. Write `data/watchlist.json` in rank order, with vetoed names removed and each removal logged
   as `--type skip` with its reason. Use `stop` from the rank output (−8%, or 1.5×ATR if wider)
   and `backstop_target` (+40%) as `target`:

```json
{"updated_at": "<ISO-8601 UTC>",
 "candidates": [
   {"symbol": "NVDA", "instrument_id": 1137, "asset_class": "stock", "score": 8.5,
    "setup": "momentum", "signals": ["rank_top3", "above_sma20", "above_sma50", "rsi_60_70"],
    "thesis": "...", "invalidation": "...", "stop": 198.1, "target": 247.6,
    "conviction": 3, "notes": "earnings 2026-08-20, exit before"}]}
```

Leave at least 5 unvetoed candidates so the `open` cycle has something to take.

7. Log one event: `bin/etoro log-event --run-id <RUN_ID> --cycle premarket --type note
   --reason "watchlist rebuilt, N candidates"`.

## Also

Note any open position whose close was below its 50-day SMA yesterday — the `open` cycle closes
it (`trend_break`, CLAUDE.md §3b). News alone is not an exit reason.

Finish with a short summary: the top 3 candidates and why, plus anything that changes the
outlook for what you already hold.
