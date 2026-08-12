import { useEffect, useState, type ReactNode } from 'react';
import { GLOSSARY, type Tone, usdSigned } from './lang';

/* ============================================================= explainers ==== */

/** A "?" that opens a definition.
 *
 *  Deliberately not a hover tooltip: on a phone there is no hover, and the old
 *  dashboard hid sample sizes and tier meanings behind hovers that a touch user
 *  could never reach. A tap opens a real dialog — a bottom sheet on mobile, a
 *  centred one on desktop — which works identically with a mouse, a finger and a
 *  screen reader.
 */
export function Explain({ termKey }: { termKey: keyof typeof GLOSSARY }) {
  const [open, setOpen] = useState(false);
  const def = GLOSSARY[termKey]!;

  return (
    <>
      <button
        type="button"
        className="explain-btn"
        aria-label={`What does "${def.term}" mean?`}
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}
      >
        ?
      </button>
      {open && (
        <Sheet title={def.term} onClose={() => setOpen(false)}>
          <p>{def.plain}</p>
          {def.reading && <p className="reading">{def.reading}</p>}
        </Sheet>
      )}
    </>
  );
}

export function Sheet(
  { title, children, onClose }: { title: string; children: ReactNode; onClose: () => void },
) {
  // Escape closes, and the page behind must not scroll while a sheet is up —
  // on iOS a scrolling backdrop under a sheet feels broken.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  return (
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        {children}
        <button type="button" className="close" onClick={onClose}>Got it</button>
      </div>
    </div>
  );
}

/* ================================================================== cards ==== */

export function Card(
  { title, hint, explain, right, children }: {
    title?: string;
    hint?: string;
    explain?: keyof typeof GLOSSARY;
    right?: ReactNode;
    children: ReactNode;
  },
) {
  return (
    <section className="card">
      {title && (
        <header>
          <h2>
            {title}
            {explain && <Explain termKey={explain} />}
          </h2>
          {right}
        </header>
      )}
      {hint && <p className="hint">{hint}</p>}
      {children}
    </section>
  );
}

/* ================================================================== stats ==== */

export function Stat(
  { label, value, valueTone, delta, deltaTone, note, hero, explain }: {
    label: string;
    value: string;
    /** Colours the figure itself. Use only where the sign is the point. */
    valueTone?: Tone;
    delta?: string | null;
    deltaTone?: Tone;
    note?: string | null;
    hero?: boolean;
    explain?: keyof typeof GLOSSARY;
  },
) {
  const toneClass = valueTone === 'good' ? ' up' : valueTone === 'bad' ? ' down' : '';
  return (
    <div className={`stat${hero ? ' hero' : ''}`}>
      <div className="label">
        {label}
        {explain && <Explain termKey={explain} />}
      </div>
      {/* A hero slot holding a phrase ("Not yet known") rather than a figure would
          run to three lines at the numeric size. */}
      <div className={`value${hero && value.length > 9 ? ' wordy' : ''}${toneClass}`}>{value}</div>
      {delta && (
        <div className={`delta ${deltaTone === 'good' ? 'up' : deltaTone === 'bad' ? 'down' : 'muted'}`}>
          {delta}
        </div>
      )}
      {note && <div className="note">{note}</div>}
    </div>
  );
}

export function Pill(
  { children, tone = 'neutral', strong }: { children: ReactNode; tone?: Tone; strong?: boolean },
) {
  return <span className={`pill ${tone}${strong ? ' strong' : ''}`}>{children}</span>;
}

/* ============================================================= risk meter ==== */

/** Where a live position sits between its planned worst case and its goal.
 *
 *  Drawn in money, not price. The bot plans every trade as "risk this much to make
 *  that much", and money is the only version of that a non-trader reads instantly.
 *  Both ends come straight from the recorded plan, so nothing here is estimated:
 *    loss at stop   = amount x leverage x (stop - entry) / entry
 *    gain at target = amount x leverage x (target - entry) / entry
 */
export function RiskMeter(
  { pnl, lossAtStop, gainAtTarget }: {
    pnl: number; lossAtStop: number; gainAtTarget: number;
  },
) {
  const min = Math.min(lossAtStop, 0);
  const max = Math.max(gainAtTarget, 0);
  const span = max - min;
  if (span <= 0) return null;

  const clamp = (v: number) => Math.max(0, Math.min(100, v));
  const at = (v: number) => clamp(((v - min) / span) * 100);
  const zero = at(0);
  const now = at(pnl);
  const winning = pnl >= 0;

  return (
    <div className="meter">
      <div className="meter-track">
        <div
          className={`meter-fill ${winning ? 'good' : 'bad'}`}
          style={winning
            ? { left: `${zero}%`, width: `${Math.max(now - zero, 0)}%` }
            : { left: `${now}%`, width: `${Math.max(zero - now, 0)}%` }}
        />
        <div className="meter-zero" style={{ left: `${zero}%` }} />
      </div>
      <div className="meter-scale">
        <span>{usdSigned(lossAtStop)} if it fails</span>
        <span>{usdSigned(gainAtTarget)} if it works</span>
      </div>
    </div>
  );
}

/* ================================================================== misc ==== */

/** Empty states say what will fill them, so a blank dashboard never reads as broken. */
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children}
    </div>
  );
}

/** Progressive disclosure: the expert detail every view keeps, one tap away. */
export function Details({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" className="linkish" onClick={() => setOpen(!open)}>
        {open ? `Hide ${label}` : `Show ${label}`}
      </button>
      {open && <div className="card-body">{children}</div>}
    </div>
  );
}

/** A long list that starts short and grows on demand.
 *
 *  The alternative — a fixed-height box with its own scrollbar — traps touch scrolling
 *  inside the panel and hides the page's own scroll position from the reader. Showing
 *  a handful and letting them ask for the rest keeps one scrollbar on the page.
 */
export function RowList<T>(
  { items, initial = 6, renderItem, moreLabel }: {
    items: T[];
    initial?: number;
    renderItem: (item: T) => ReactNode;
    /** Noun for the button, e.g. "trades" -> "Show all 48 trades". */
    moreLabel: string;
  },
) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? items : items.slice(0, initial);

  return (
    <>
      <div className="rows">{shown.map(renderItem)}</div>
      {items.length > initial && (
        <button type="button" className="linkish" onClick={() => setExpanded(!expanded)}>
          {expanded ? `Show fewer ${moreLabel}` : `Show all ${items.length} ${moreLabel}`}
        </button>
      )}
    </>
  );
}

export function Tabs<T extends string>(
  { tabs, active, onChange }: {
    tabs: { id: T; label: string }[];
    active: T;
    onChange: (id: T) => void;
  },
) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          className="tab"
          aria-selected={active === t.id}
          onClick={() => onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
