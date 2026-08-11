import { useCallback, useEffect, useState } from 'react';
import {
  AuthError, api,
  type Overview, type Performance, type Position, type Rule, type Run, type Stats, type Trade,
} from './api';
import { Login } from './Login';
import { Tabs } from './components';
import { HistoryView } from './views/HistoryView';
import { LearningView } from './views/LearningView';
import { NowView } from './views/NowView';
import { PerformanceView } from './views/PerformanceView';

type Theme = 'light' | 'dark' | 'auto';
type TabId = 'now' | 'growth' | 'learning' | 'history';

interface Data {
  overview: Overview;
  performance: Performance;
  stats: Stats;
  positions: { ts: string | null; positions: Position[] };
  trades: Trade[];
  runs: Run[];
  rules: Rule[];
}

/* Short labels: four tabs have to fit across a 360px screen without scrolling. */
const TABS: { id: TabId; label: string }[] = [
  { id: 'now', label: 'Now' },
  { id: 'growth', label: 'Growth' },
  { id: 'learning', label: 'Learning' },
  { id: 'history', label: 'History' },
];

const tabFromHash = (): TabId => {
  const id = window.location.hash.replace('#', '') as TabId;
  return TABS.some((t) => t.id === id) ? id : 'now';
};

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The tab lives in the URL hash so Android's back button steps between tabs
  // instead of leaving the dashboard, and so a view can be linked to directly.
  const [tab, setTab] = useState<TabId>(tabFromHash);
  const [busy, setBusy] = useState(false);
  const [theme, setTheme] = useState<Theme>(
    () => (localStorage.getItem('theme') as Theme | null) ?? 'auto',
  );

  // 'auto' follows the OS; resolve it so the toggle can offer the opposite of what
  // the viewer is actually looking at, rather than the opposite of the stored value.
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches,
  );
  const resolvedTheme = theme === 'auto' ? (systemDark ? 'dark' : 'light') : theme;

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (theme === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
  }, [theme]);

  const load = useCallback(async (showBusy = false) => {
    if (showBusy) setBusy(true);
    try {
      const [overview, performance, stats, positions, trades, runs, rules] = await Promise.all([
        api.overview(), api.performance(), api.stats(),
        api.positions(), api.trades(100), api.runs(30), api.rules(),
      ]);
      setData({ overview, performance, stats, positions, trades, runs, rules });
      setAuthed(true);
      setError(null);
    } catch (err) {
      if (err instanceof AuthError) { setAuthed(false); return; }
      setError(err instanceof Error ? err.message : 'Could not reach the bot.');
    } finally {
      if (showBusy) setBusy(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Refresh on focus — a cycle may have run while the tab was in the background.
  useEffect(() => {
    const onFocus = () => { if (authed) void load(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [authed, load]);

  // Poll while the tab is visible. The bot refreshes portfolio.json every 2 minutes, so
  // without this an open tab would sit on whatever it fetched at page load. Paused when
  // hidden: a backgrounded tab hitting the API forever is waste, and the focus handler
  // above already covers the return.
  useEffect(() => {
    if (!authed) return undefined;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 60_000);
    return () => clearInterval(id);
  }, [authed, load]);

  // Switching tabs should start at the top; without this a long History scroll
  // carries over into a short Now view and lands the reader in dead space.
  useEffect(() => { window.scrollTo({ top: 0 }); }, [tab]);

  // Keep state and URL in step in both directions, so the browser's own back and
  // forward controls move between tabs.
  useEffect(() => {
    const onHashChange = () => setTab(tabFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const selectTab = useCallback((id: TabId) => {
    window.location.hash = id;
    setTab(id);
  }, []);

  const signOut = useCallback(async () => {
    await api.logout();
    setAuthed(false);
  }, []);

  if (authed === false) return <Login onSuccess={() => { setAuthed(null); void load(); }} />;

  if (authed === null || !data) {
    return (
      <div className="app">
        <div className="stack" style={{ paddingTop: 48 }}>
          {error ? <p className="error">{error}</p> : <p className="subtle">Loading…</p>}
        </div>
      </div>
    );
  }

  const { overview, performance, stats, positions, trades, runs, rules } = data;

  return (
    <div className="app">
      <header className="appbar">
        <div className="appbar-row">
          <h1>
            Trading bot
            {/* Never let this scroll away: "is this real money?" is the first thing
                anyone who is not the owner will want to know. */}
            <span className="demo-flag">Practice money</span>
          </h1>
          <div className="appbar-actions">
            <button
              type="button"
              className="icon ghost"
              aria-label={`Switch to ${resolvedTheme === 'dark' ? 'light' : 'dark'} mode`}
              title={`Switch to ${resolvedTheme === 'dark' ? 'light' : 'dark'} mode`}
              onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
            >
              {resolvedTheme === 'dark' ? '☀' : '☾'}
            </button>
            <button
              type="button"
              className="icon ghost"
              aria-label="Refresh"
              title="Refresh"
              disabled={busy}
              onClick={() => void load(true)}
            >
              {busy ? '···' : '↻'}
            </button>
            {/* Labelled on a desktop, icon-only on a narrow phone where the label
                would push the title onto a second line. */}
            <button
              type="button"
              className="ghost only-wide"
              onClick={signOut}
            >
              Sign out
            </button>
            <button
              type="button"
              className="icon ghost only-narrow"
              aria-label="Sign out"
              title="Sign out"
              onClick={signOut}
            >
              ⏻
            </button>
          </div>
        </div>
        <Tabs tabs={TABS} active={tab} onChange={selectTab} />
      </header>

      {error && <p className="error" style={{ marginTop: 14 }}>{error}</p>}

      {tab === 'now' && (
        <NowView
          overview={overview}
          positions={positions.positions}
          performance={performance}
          trades={trades}
        />
      )}
      {tab === 'growth' && (
        <PerformanceView performance={performance} stats={stats} overview={overview} />
      )}
      {tab === 'learning' && <LearningView stats={stats} rules={rules} />}
      {tab === 'history' && <HistoryView trades={trades} runs={runs} />}

      <p className="footnote">
        Read-only view of a practice account. Trades are decided by the scheduled runs,
        never from this page.
      </p>
    </div>
  );
}
