import type { Rule, Stats } from '../api';
import { BarChart, type Bar } from '../charts/BarChart';
import { Card, Empty, Pill, Stat } from '../components';
import {
  errorCategory, number, pct, rValue, setup as setupOf, signal, tier as tierOf,
} from '../lang';

/** What the bot has actually learned, and what it still gets wrong.
 *
 *  Every cohort here carries its sample size in words next to it. That is the whole
 *  discipline of this view: a +2R average over three trades and one over sixty look
 *  identical on a bar chart, and only one of them means anything.
 */
export function LearningView({ stats, rules }: { stats: Stats; rules: Rule[] }) {
  const cohortNote = (n: number, tierKey: string, extra?: string) =>
    [
      `${n} trade${n === 1 ? '' : 's'}`,
      tierOf(tierKey).label.toLowerCase(),
      extra,
    ].filter(Boolean).join(' · ');

  const setupBars: Bar[] = Object.entries(stats.by_setup ?? {})
    .map(([key, c]) => ({
      label: setupOf(key).label,
      value: c.expectancy_r,
      note: cohortNote(c.n, c.tier, `${pct(c.win_rate)} made money`),
    }))
    .sort((a, b) => b.value - a.value);

  const signalBars: Bar[] = Object.entries(stats.by_signal ?? {})
    .map(([key, c]) => ({
      label: signal(key),
      value: c.expectancy_r,
      note: cohortNote(c.n, c.tier, `${pct(c.win_rate)} made money`),
    }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 8);

  const errorBars: Bar[] = Object.entries(stats.error_categories ?? {})
    .map(([key, count]) => {
      const meaning = errorCategory(key);
      return {
        label: meaning.label,
        value: count,
        note: meaning.blurb,
        tone: (key === 'none' ? 'good' : 'neutral') as Bar['tone'],
      };
    })
    .sort((a, b) => b.value - a.value);

  const convictionBars: Bar[] = Object.entries(stats.by_conviction ?? {})
    .map(([key, c]) => ({
      label: `Confidence ${key} out of 5`,
      value: c.expectancy_r,
      note: cohortNote(c.n, c.tier, `${pct(c.win_rate)} made money`),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const activeRules = rules.filter((r) => !r.retired);
  const quality = stats.stop_and_exit_quality;

  return (
    <div className="stack">
      <Card
        title="Which kinds of trade pay"
        explain="setup"
        hint="The bot files every trade under one of five patterns. Bars to the right made
              money on average; bars to the left lost it. Read the sample size under each
              bar before believing it."
      >
        <BarChart
          bars={setupBars}
          diverging
          format={rValue}
          emptyMessage="Nothing to compare yet — this fills in once trades start finishing."
        />
      </Card>

      <Card
        title="Which observations pay"
        explain="signal"
        hint="The eight most profitable things the bot notices before buying. Observations
              that keep turning up in losing trades are what its next rule gets written
              about."
      >
        <BarChart
          bars={signalBars}
          diverging
          format={rValue}
          emptyMessage="No observations have enough finished trades behind them yet."
        />
      </Card>

      <Card
        title="Where it goes wrong"
        explain="mistakes"
        hint="After every finished trade the bot names what it got wrong, choosing from a
              fixed list so the answers can be counted rather than just read."
      >
        <BarChart
          bars={errorBars}
          format={(v) => `${v}`}
          emptyMessage="No finished trades to grade yet."
        />
        {errorBars.length > 0 && errorBars[0]!.value > 0 && (
          <p className="chart-caption">
            The tallest bar is what to fix next. Once the bot writes a rule aimed at it,
            that bar should start shrinking — if it does not, the rule is not working.
          </p>
        )}
      </Card>

      {convictionBars.length > 0 && (
        <Card
          title="Does its confidence mean anything?"
          explain="conviction"
          hint="The bot rates its confidence from 1 to 5 before it knows the outcome. If that
                rating is worth anything, the higher numbers should earn more."
        >
          <BarChart bars={convictionBars} diverging format={rValue} />
        </Card>
      )}

      <Card
        title="Were the exits set well?"
        explain="stopQuality"
        hint="Two health checks on the automatic buy and sell levels, rather than on the
              trade ideas themselves."
      >
        <div className="statgrid">
          <Stat
            label="How far winners dipped first"
            value={rValue(quality?.avg_mae_r_of_winners)}
            note="Close to −1.00R means the safety net is set too tight and is cutting off trades that would have worked."
          />
          <Stat
            label="How much profit losers showed"
            value={rValue(quality?.avg_mfe_r_of_losers)}
            note="Well above zero means it watched gains appear and then let them turn into losses."
          />
        </div>
      </Card>

      <Card
        title={`Rules it has written for itself${activeRules.length ? ` (${activeRules.length})` : ''}`}
        explain="rules"
        hint="These are not rules a person gave the bot. It writes them during a weekly
              review of its own results, and each one carries the evidence behind it."
      >
        {activeRules.length === 0 ? (
          <Empty title="No rules yet">
            The bot writes its first rules once it has reviewed enough finished trades to see
            a pattern worth acting on.
          </Empty>
        ) : (
          <div className="rows">
            {activeRules.map((r) => {
              const t = tierOf(r.tier);
              return (
                <div className="row-item" key={r.id}>
                  <div className="row-main">
                    {r.title}
                    <Pill tone={r.tier === 'established' ? 'good' : 'neutral'}>{t.label}</Pill>
                  </div>
                  <div className="row-value muted" style={{ fontWeight: 500, fontSize: 12 }}>
                    {r.id}
                  </div>
                  <div className="row-sub">
                    {t.blurb}
                    {typeof r.n === 'number' ? ` Based on ${r.n} trades.` : ''}
                    {r.updated ? ` Written ${r.updated}.` : ''}
                  </div>
                  {r.body && <div className="row-note">{r.body}</div>}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {stats.by_asset_class && Object.keys(stats.by_asset_class).length > 0 && (
        <Card title="Shares versus crypto">
          <BarChart
            bars={Object.entries(stats.by_asset_class).map(([key, c]) => ({
              label: key === 'crypto' ? 'Crypto' : key === 'stock' ? 'Shares and funds' : key,
              value: c.expectancy_r,
              note: cohortNote(c.n, c.tier, `total ${number(c.total_r)}R`),
            }))}
            diverging
            format={rValue}
          />
        </Card>
      )}
    </div>
  );
}
