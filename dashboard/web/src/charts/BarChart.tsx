import type { Tone } from '../lang';

export interface Bar {
  label: string;
  value: number;
  /** Sample size / evidence tier / win rate — shown under the bar, always. */
  note?: string;
  /** Overrides the sign-based colour, for counts where "more" is not "better". */
  tone?: Tone;
}

interface Props {
  bars: Bar[];
  /** Values straddle zero, so the baseline sits mid-track and the two arms take
   *  opposite hues. Otherwise bars grow from the left in one hue. */
  diverging?: boolean;
  format?: (v: number) => string;
  emptyMessage?: string;
}

/** Horizontal bars in HTML rather than SVG.
 *
 *  The labels here are full plain-English phrases ("Above its 50-day average price"),
 *  which an SVG chart can only truncate — the old one cut them at 18 characters, which
 *  on a phone left "Above its 50-day…" against an unreadable 40px plot. In HTML the
 *  label wraps, the track takes the full width, and there is nothing to measure.
 *
 *  Notes are printed under every bar instead of hidden behind a hover, because sample
 *  size is exactly the context that stops someone over-reading a two-trade cohort — and
 *  a hover cannot be reached on a touchscreen at all.
 */
export function BarChart({ bars, diverging = false, format, emptyMessage }: Props) {
  const fmt = format ?? ((v: number) => v.toFixed(2));

  if (bars.length === 0) {
    return <div className="empty">{emptyMessage ?? 'Nothing to show yet.'}</div>;
  }

  const maxAbs = Math.max(...bars.map((b) => Math.abs(b.value)), 0.0001);

  return (
    <div className="bars">
      {bars.map((bar) => {
        const negative = bar.value < 0;
        const tone: Tone = bar.tone ?? (negative ? 'bad' : 'good');
        // Diverging: zero is the middle of the track and bars grow both ways.
        // Sequential: zero is the left edge.
        const magnitude = (Math.abs(bar.value) / maxAbs) * (diverging ? 50 : 100);
        const style = diverging
          ? { left: negative ? `${50 - magnitude}%` : '50%', width: `${magnitude}%` }
          : { left: '0%', width: `${magnitude}%` };

        return (
          <div className="bar-row" key={bar.label}>
            <div className="bar-head">
              <span className="bar-label">{bar.label}</span>
              <span className={`bar-value ${tone === 'bad' ? 'down' : tone === 'good' ? 'up' : ''}`}>
                {fmt(bar.value)}
              </span>
              {/* The value repeats the bar's colour on purpose; the sign is also in
                  the text and in which way the bar points. */}
            </div>
            <div className="bar-track">
              {diverging && <div className="bar-zero" />}
              <div className={`bar-fill ${tone}`} style={style} />
            </div>
            {bar.note && <div className="bar-note">{bar.note}</div>}
          </div>
        );
      })}
    </div>
  );
}
