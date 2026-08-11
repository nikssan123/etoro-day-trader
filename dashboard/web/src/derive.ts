/** Numbers the views need but the API does not hand over directly.
 *
 *  Kept out of the components so each one is testable by eye and stated once. Nothing
 *  here invents data: every function returns null rather than guessing when the inputs
 *  the bot recorded are incomplete.
 */

import type { Overview, Performance, Position, Trade } from './api';

/* --------------------------------------------------------------- freshness ---- */

export type Health = 'live' | 'stale' | 'down';

/** How much to trust what is on screen.
 *
 *  The bot re-snapshots the portfolio every couple of minutes, so a timestamp older
 *  than an hour means something has stopped — the schedule, the container, or the API
 *  credentials. That is worth showing plainly rather than serving stale numbers as if
 *  they were live. */
export function health(ts?: string | null): Health {
  if (!ts) return 'down';
  const age = Date.now() - new Date(ts.endsWith('Z') ? ts : `${ts}Z`).getTime();
  if (!Number.isFinite(age)) return 'down';
  if (age < 20 * 60_000) return 'live';
  if (age < 3 * 3600_000) return 'stale';
  return 'down';
}

export const HEALTH_LABEL: Record<Health, string> = {
  live: 'Running normally',
  stale: 'No recent update',
  down: 'Not responding',
};

/* ------------------------------------------------------------- performance ---- */

/** Growth since the bot started, and the same figure for each benchmark.
 *
 *  The series arrive already indexed to 100 at the first sample, so "value minus 100"
 *  is the percentage change since day one for every line without further arithmetic. */
export function growth(perf: Performance): {
  botPct: number | null;
  benchmarks: { symbol: string; pct: number }[];
  /** Percentage points the bot is ahead of the strongest benchmark. Null with none. */
  vsBest: { symbol: string; diff: number } | null;
} {
  const last = perf.points[perf.points.length - 1];
  if (!last) return { botPct: null, benchmarks: [], vsBest: null };

  const botPct = typeof last.equity === 'number' ? last.equity - 100 : null;
  const benchmarks = perf.symbols
    .map((symbol) => ({ symbol, pct: typeof last[symbol] === 'number' ? (last[symbol] as number) - 100 : null }))
    .filter((b): b is { symbol: string; pct: number } => b.pct !== null);

  let vsBest: { symbol: string; diff: number } | null = null;
  if (botPct !== null && benchmarks.length > 0) {
    const best = benchmarks.reduce((a, b) => (b.pct > a.pct ? b : a));
    vsBest = { symbol: best.symbol, diff: botPct - best.pct };
  }
  return { botPct, benchmarks, vsBest };
}

/** Benchmark tickers as the bot records them, in words. */
export const BENCHMARK_NAMES: Record<string, string> = {
  SPX500: 'S&P 500',
  NSDQ100: 'Nasdaq 100',
  BTC: 'Bitcoin',
};

export const benchmarkName = (symbol: string): string => BENCHMARK_NAMES[symbol] ?? symbol;

/* ------------------------------------------------------- money value of 1R ---- */

/** What one unit of risk is worth in dollars, averaged over trades that recorded it.
 *
 *  This is what turns "+0.34R" into "+$110 a trade" — the single most useful
 *  translation on the page. Returns null rather than falling back to the documented
 *  ~$325, because a made-up denominator would quietly mislead. */
export function dollarsPerR(trades: Trade[]): number | null {
  const values = trades
    .map((t) => t.risk_r)
    .filter((v): v is number => typeof v === 'number' && v > 0);
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/* ---------------------------------------------------------------- position ---- */

export interface PositionEconomics {
  pnl: number;
  /** Gain or loss as a share of the money committed, not of the whole account. */
  pnlPct: number | null;
  /** What a stop-out would cost, in dollars. Negative. */
  lossAtStop: number | null;
  /** What hitting the target would pay, in dollars. Positive. */
  gainAtTarget: number | null;
  daysHeld: number | null;
  isLong: boolean;
}

/** Recast a position from prices into money.
 *
 *  A non-trader cannot read "entry 215.30, stop 198.10, target 247.60" — but everyone
 *  reads "risking $324 to make $600, currently up $124". Leverage is applied because
 *  the position moves with the full exposure while only the margin is committed.
 */
export function positionEconomics(p: Position): PositionEconomics {
  const pnl = p.unrealized_pnl ?? 0;
  const entry = p.open_rate;
  const amount = p.amount;
  const isLong = p.is_buy !== false;

  const daysHeld = p.opened_at
    ? Math.max(
      0,
      (Date.now() - new Date(p.opened_at.endsWith('Z') ? p.opened_at : `${p.opened_at}Z`).getTime())
        / 86_400_000,
    )
    : null;

  if (!entry || !amount) {
    return { pnl, pnlPct: null, lossAtStop: null, gainAtTarget: null, daysHeld, isLong };
  }

  // Live values from eToro win over the ones recorded in the thesis: the thesis is
  // what was intended at entry, eToro is what is actually protecting the position now.
  const stop = p.stop_loss ?? p.stop;
  const target = p.take_profit ?? p.target;
  const exposure = amount * (p.leverage ?? 1);
  const dir = isLong ? 1 : -1;
  const move = (price: number) => exposure * ((price - entry) / entry) * dir;

  return {
    pnl,
    pnlPct: pnl / amount,
    lossAtStop: typeof stop === 'number' && stop > 0 ? move(stop) : null,
    gainAtTarget: typeof target === 'number' && target > 0 ? move(target) : null,
    daysHeld,
    isLong,
  };
}

/* ----------------------------------------------------------------- summary ---- */

/** The one-sentence answer to "what is the bot doing right now".
 *
 *  Composed rather than templated with blanks, so an account with no positions and no
 *  history reads as a real sentence instead of "Holding 0 positions, up $0".
 */
export function activitySentence(overview: Overview, positions: Position[]): string {
  const open = positions.length;
  if (open === 0) {
    return overview.closed_trades > 0
      ? 'It is holding nothing at the moment — everything it bought has been sold.'
      : 'It has not bought anything yet. The first purchase happens on a scheduled run.';
  }

  const pnl = positions.reduce((sum, p) => sum + (p.unrealized_pnl ?? 0), 0);
  const committed = positions.reduce((sum, p) => sum + (p.amount ?? 0), 0);
  const noun = open === 1 ? 'one position' : `${open} positions`;
  const direction = pnl > 0 ? 'ahead by' : pnl < 0 ? 'behind by' : 'level at';
  const money = Math.abs(pnl).toLocaleString('en-US', {
    style: 'currency', currency: 'USD', maximumFractionDigits: 0,
  });
  const stake = committed.toLocaleString('en-US', {
    style: 'currency', currency: 'USD', maximumFractionDigits: 0,
  });

  return `It is holding ${noun} with ${stake} committed, ${direction} ${money} so far.`;
}
