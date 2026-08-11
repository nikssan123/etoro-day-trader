/** Plain-English layer.
 *
 *  The bot records in trader shorthand — `outcome_r`, `stop_hit`, `late_entry`,
 *  `above_sma50`. That vocabulary is correct and must stay in the data, but showing it
 *  raw makes the dashboard unreadable to anyone who doesn't already trade. Every
 *  translation lives here so the views can stay layout-only, and so a new tag spelling
 *  needs one edit rather than five.
 *
 *  Rule followed throughout: give the plain phrase first, keep the technical term
 *  available as secondary text or in the glossary. Nothing is hidden, only re-ordered.
 */

/* ---------------------------------------------------------------- glossary ---- */

export interface Definition {
  /** Heading shown at the top of the explainer. */
  term: string;
  /** One sentence a non-trader can act on. No jargon inside the definition. */
  plain: string;
  /** Optional second sentence: how to read the number well or badly. */
  reading?: string;
}

export const GLOSSARY: Record<string, Definition> = {
  r: {
    term: 'R — the bot’s unit of risk',
    plain:
      'Before it buys anything, the bot decides how much it is willing to lose on that '
      + 'trade. That amount is 1R — roughly $325 here. Every result is measured against it.',
    reading:
      'A trade that made +2R made twice what it was risking. A trade that lost −1R lost '
      + 'exactly what was planned for. Losing more than −1R means something went wrong.',
  },
  expectancy: {
    term: 'Average result per trade',
    plain:
      'Add up every finished trade and divide by how many there were. It answers one '
      + 'question: does this bot make money on an average trade, or lose it?',
    reading:
      'Above zero is a real edge. Below zero means the strategy loses money over time even '
      + 'if some individual trades looked great.',
  },
  rolling20: {
    term: 'Last 20 trades',
    plain:
      'The same average, but only over the 20 most recent finished trades — so it reflects '
      + 'how the bot is deciding now, not how it decided months ago.',
    reading:
      'The direction matters more than the level. A line that climbs means the bot is '
      + 'learning; a flat line means it is repeating itself.',
  },
  winRate: {
    term: 'Win rate',
    plain: 'The share of finished trades that made money.',
    reading:
      'A high win rate is not the goal on its own. Winning 40% of the time is fine if the '
      + 'wins are much bigger than the losses.',
  },
  profitFactor: {
    term: 'Profit factor',
    plain: 'Total money won divided by total money lost.',
    reading: 'Above 1.0 means it made more than it lost. Below 1.0 means it did not.',
  },
  equity: {
    term: 'Account value',
    plain:
      'What the demo account is worth right now: cash plus everything currently held. '
      + 'This is play money — no real funds are involved.',
  },
  benchmark: {
    term: 'Beating the market',
    plain:
      'Everything on this chart starts at 100 on the same day, so the lines can be compared '
      + 'directly regardless of their real prices.',
    reading:
      'If the bot’s line is above the market lines it is genuinely adding something. If it '
      + 'is below, buying the index and doing nothing would have done better.',
  },
  stop: {
    term: 'Stop-loss',
    plain:
      'A price set in advance where the position sells automatically to cap the loss. It is '
      + 'the safety net that makes the risk knowable before the trade is placed.',
  },
  target: {
    term: 'Target',
    plain: 'The price at which the position sells automatically to take the profit.',
  },
  setup: {
    term: 'Setup',
    plain:
      'The kind of pattern the bot thought it saw. Grouping trades this way shows which '
      + 'patterns actually pay and which just feel convincing.',
  },
  signal: {
    term: 'Signals',
    plain:
      'The individual observations behind a trade — things like "price is above its 50-day '
      + 'average". One trade usually has several.',
    reading:
      'Signals that keep showing up in losing trades are the raw material for the bot’s '
      + 'next rule.',
  },
  conviction: {
    term: 'Confidence',
    plain:
      'How sure the bot said it was, from 1 to 5, recorded before the outcome was known.',
    reading:
      'Comparing this against results is the only way to tell whether its confidence means '
      + 'anything at all.',
  },
  evidence: {
    term: 'Evidence strength',
    plain:
      'How many finished trades sit behind a number. Three trades prove nothing; thirty '
      + 'start to.',
    reading:
      'The bot is only allowed to refuse a trade based on a pattern once it has 30+ examples '
      + 'of it. Below that, the pattern can nudge its thinking but not overrule it.',
  },
  mistakes: {
    term: 'Mistake categories',
    plain:
      'After every finished trade the bot names what it got wrong, from a fixed short list '
      + 'so the answers can be counted.',
    reading: 'The tallest bar is what to fix next. It should shrink after a rule targets it.',
  },
  stopQuality: {
    term: 'Were the exits set well?',
    plain:
      'Two health checks. The first asks how far winning trades dropped before recovering — '
      + 'if that is close to a full loss, the safety net is set too tight and is killing '
      + 'trades that would have worked. The second asks how much profit losing trades showed '
      + 'before dying — if that is high, the bot is holding on too long.',
  },
  cycle: {
    term: 'Cycle',
    plain:
      'One scheduled run. The bot wakes up, looks at the market, decides, and goes back to '
      + 'sleep. This list is how you tell the schedule is actually firing.',
  },
  rules: {
    term: 'Learned rules',
    plain:
      'Rules the bot wrote for itself after reviewing its own results — not rules a human '
      + 'gave it.',
  },
  demo: {
    term: 'Demo account',
    plain:
      'Fake money on a practice account. The prices and fees are real, the funds are not, '
      + 'and the software has no ability to touch a real account.',
  },
};

/* ------------------------------------------------------------ enumerations ---- */

/** Why a position was closed. Closed vocabulary from CLAUDE.md §7. */
const EXIT_REASONS: Record<string, { label: string; tone: Tone }> = {
  stop_hit: { label: 'Safety net triggered', tone: 'bad' },
  target_hit: { label: 'Hit its goal', tone: 'good' },
  thesis_invalidated: { label: 'Reason no longer held', tone: 'neutral' },
  time_stop: { label: 'Held too long, cut', tone: 'neutral' },
  risk_management: { label: 'Trimmed for safety', tone: 'neutral' },
  manual: { label: 'Closed by hand', tone: 'neutral' },
};

/** What the bot decided it got wrong. Closed vocabulary from CLAUDE.md §7. */
const ERROR_CATEGORIES: Record<string, { label: string; blurb: string }> = {
  thesis_wrong: {
    label: 'The idea was simply wrong',
    blurb: 'The move it expected never happened.',
  },
  late_entry: {
    label: 'Bought too late',
    blurb: 'It joined a move that had already mostly happened.',
  },
  stop_too_tight: {
    label: 'Safety net too tight',
    blurb: 'Normal wobble triggered the exit before the idea had a chance.',
  },
  sizing: { label: 'Wrong position size', blurb: 'Too much or too little money committed.' },
  exit_too_early: { label: 'Sold too early', blurb: 'It left most of the move on the table.' },
  market_regime: {
    label: 'Wrong market conditions',
    blurb: 'The idea was reasonable but the whole market went the other way.',
  },
  execution: { label: 'Execution slip', blurb: 'The order itself went wrong.' },
  none: { label: 'No mistake', blurb: 'The plan worked as intended.' },
};

/** The five setups the bot is allowed to record. */
const SETUPS: Record<string, { label: string; blurb: string }> = {
  breakout: {
    label: 'Breakout',
    blurb: 'Buying as the price pushes above a level it has been stuck under.',
  },
  pullback: {
    label: 'Pullback',
    blurb: 'Buying a dip inside a trend that is otherwise still rising.',
  },
  momentum: {
    label: 'Momentum',
    blurb: 'Buying something already moving strongly, betting it keeps going.',
  },
  mean_reversion: {
    label: 'Snap-back',
    blurb: 'Buying something that has fallen unusually far, betting it bounces.',
  },
  catalyst: {
    label: 'News catalyst',
    blurb: 'Trading around a specific event such as earnings.',
  },
};

/** Evidence tiers. The bot may only veto a trade on an `established` pattern. */
const TIERS: Record<string, { label: string; blurb: string }> = {
  established: {
    label: 'Proven',
    blurb: '30+ finished trades. Strong enough that the bot may refuse a trade over it.',
  },
  provisional: {
    label: 'Early signal',
    blurb: '10+ finished trades. Can influence the bot’s ranking, but cannot veto a trade.',
  },
  hypothesis: {
    label: 'Too early to tell',
    blurb: 'Fewer than 10 finished trades. Currently changes nothing.',
  },
};

export type Tone = 'good' | 'bad' | 'neutral';

export const exitReason = (key?: string | null): { label: string; tone: Tone } =>
  (key && EXIT_REASONS[key]) || { label: prettify(key), tone: 'neutral' };

export const errorCategory = (key?: string | null): { label: string; blurb: string } =>
  (key && ERROR_CATEGORIES[key]) || { label: prettify(key), blurb: '' };

export const setup = (key?: string | null): { label: string; blurb: string } =>
  (key && SETUPS[key]) || { label: prettify(key), blurb: '' };

export const tier = (key?: string | null): { label: string; blurb: string } =>
  (key && TIERS[key]) || { label: prettify(key), blurb: '' };

/* ----------------------------------------------------------- signal tags ---- */

/** Exact matches first; anything else falls through to the pattern rules below.
 *  Tag spellings are the bot's to choose, so this can only ever be best-effort —
 *  `prettify` guarantees something readable for tags coined after this was written. */
const SIGNALS: Record<string, string> = {
  above_sma20: 'Above its 20-day average price',
  above_sma50: 'Above its 50-day average price',
  above_sma200: 'Above its 200-day average price',
  below_sma20: 'Below its 20-day average price',
  below_sma50: 'Below its 50-day average price',
  below_sma200: 'Below its 200-day average price',
  golden_cross: 'Short-term average crossed above the long-term one',
  death_cross: 'Short-term average crossed below the long-term one',
  near_20d_high: 'Near its highest price in 20 days',
  near_20d_low: 'Near its lowest price in 20 days',
  new_52w_high: 'At a one-year high',
  new_52w_low: 'At a one-year low',
  earnings_beat: 'Beat its earnings forecast',
  earnings_miss: 'Missed its earnings forecast',
  earnings_soon: 'Earnings due shortly',
  sector_leading: 'Its sector is leading the market',
  sector_lagging: 'Its sector is lagging the market',
  oversold: 'Sold off unusually hard',
  overbought: 'Bought up unusually hard',
  high_volume: 'Trading on unusually heavy volume',
  gap_up: 'Opened well above yesterday’s close',
  gap_down: 'Opened well below yesterday’s close',
};

export function signal(tag: string): string {
  const exact = SIGNALS[tag];
  if (exact) return exact;

  // `rsi_62` — momentum on a 0-100 scale, where the number is the interesting part.
  const rsi = tag.match(/^rsi[_-]?(\d+)$/i);
  if (rsi) {
    const v = Number(rsi[1]);
    const mood = v >= 70 ? 'very strong' : v >= 55 ? 'strong' : v <= 30 ? 'very weak' : v <= 45 ? 'weak' : 'neutral';
    return `Momentum ${v} (${mood})`;
  }

  // `vol_2x`, `vol_1.5x` — how busy trading was versus a normal day.
  const vol = tag.match(/^vol(?:ume)?[_-]?([\d.]+)x$/i);
  if (vol) return `${vol[1]}× its normal trading volume`;

  // `near_50d_high`, `near_10d_low` — generalises the exact entries above.
  const range = tag.match(/^near[_-](\d+)d[_-](high|low)$/i);
  if (range) {
    return `Near its ${range[2]!.toLowerCase() === 'high' ? 'highest' : 'lowest'} price in ${range[1]} days`;
  }

  // `above_sma123` / `below_ema50` for any period.
  const ma = tag.match(/^(above|below)[_-](?:sma|ema|ma)[_-]?(\d+)$/i);
  if (ma) return `${ma[1]![0]!.toUpperCase()}${ma[1]!.slice(1)} its ${ma[2]}-day average price`;

  return prettify(tag);
}

/** Last resort: `some_unknown_tag` -> `Some unknown tag`. */
export function prettify(key?: string | null): string {
  if (!key) return '—';
  const spaced = key.replace(/[_-]+/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/* ------------------------------------------------------------- formatters ---- */

export const usd = (v?: number | null, opts: { cents?: boolean } = {}): string =>
  typeof v === 'number'
    ? v.toLocaleString('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: opts.cents ? 2 : 0,
    })
    : '—';

/** Signed money, for anything that can go either way (P&L, daily change). */
export const usdSigned = (v?: number | null, opts: { cents?: boolean } = {}): string =>
  typeof v === 'number' ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${usd(Math.abs(v), opts)}` : '—';

/** Compact money for tight mobile rows: $101.3k. */
export const usdCompact = (v?: number | null): string => {
  if (typeof v !== 'number') return '—';
  if (Math.abs(v) >= 1000) {
    return `${v < 0 ? '−' : ''}$${(Math.abs(v) / 1000).toFixed(1)}k`;
  }
  return usd(v);
};

export const rValue = (v?: number | null): string =>
  typeof v === 'number' ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}R` : '—';

export const pct = (v?: number | null, digits = 0): string =>
  typeof v === 'number' ? `${(v * 100).toFixed(digits)}%` : '—';

export const pctSigned = (v?: number | null, digits = 1): string =>
  typeof v === 'number'
    ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(digits)}%`
    : '—';

export const number = (v?: number | null, digits = 2): string =>
  typeof v === 'number' ? v.toFixed(digits) : '—';

/** The bot writes UTC with a trailing Z; Safari needs that intact to parse it. */
function parse(s?: string | null): Date | null {
  if (!s) return null;
  const d = new Date(s.endsWith('Z') || s.includes('+') ? s : `${s}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "3 minutes ago" / "in 2 hours". The primary freshness cue on the status card —
 *  a raw UTC timestamp does not tell a casual reader whether the bot is alive. */
export function ago(s?: string | null): string {
  const d = parse(s);
  if (!d) return 'never';
  const secs = Math.round((Date.now() - d.getTime()) / 1000);
  const abs = Math.abs(secs);
  const suffix = (n: number, unit: string) => {
    const plural = `${n} ${unit}${n === 1 ? '' : 's'}`;
    return secs >= 0 ? `${plural} ago` : `in ${plural}`;
  };
  if (abs < 60) return secs >= 0 ? 'just now' : 'in a moment';
  if (abs < 3600) return suffix(Math.round(abs / 60), 'minute');
  if (abs < 86400) return suffix(Math.round(abs / 3600), 'hour');
  if (abs < 2592000) return suffix(Math.round(abs / 86400), 'day');
  return suffix(Math.round(abs / 2592000), 'month');
}

/** "11 Aug" — short enough for a card header, unambiguous across locales. */
export const shortDate = (s?: string | null): string => {
  const d = parse(s);
  return d ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '—';
};

/** "11 Aug 2026, 14:32" in the viewer's own timezone. */
export const dateTime = (s?: string | null): string => {
  const d = parse(s);
  return d
    ? d.toLocaleString('en-GB', {
      day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    })
    : '—';
};

/** Duration in words: the bot records `hold_days`, which reads badly as "0 days". */
export const holdLength = (days?: number | null): string => {
  if (typeof days !== 'number') return '—';
  if (days < 1) return 'less than a day';
  const whole = Math.round(days);
  return `${whole} day${whole === 1 ? '' : 's'}`;
};
