import type { Overview, Performance, Stats } from '../api';
import { Card, Details, Empty, Stat } from '../components';
import { benchmarkName, growth } from '../derive';
import { LineChart, type Series } from '../charts/LineChart';
import { dateTime, number, pctSigned, rValue, shortDate } from '../lang';

const SERIES_COLORS = ['var(--series-2)', 'var(--series-3)', 'var(--series-4)'];

/** Two questions, in order of importance: is it beating the market, and is it
 *  getting better? Each chart carries a caption saying what a good reading looks
 *  like, because a line going up is not self-explanatory to a non-trader. */
export function PerformanceView(
  { performance, stats, overview }: {
    performance: Performance; stats: Stats; overview: Overview;
  },
) {
  const { botPct, benchmarks, vsBest } = growth(performance);
  const rolling = stats.rolling20_expectancy_r ?? [];

  const perfSeries: Series[] = [
    { key: 'equity', label: 'This bot', color: 'var(--series-1)' },
    ...performance.symbols.map((sym, i) => ({
      key: sym,
      label: benchmarkName(sym),
      color: SERIES_COLORS[i % SERIES_COLORS.length]!,
      muted: true,
    })),
  ];

  return (
    <div className="stack">
      <div className="statgrid">
        <Stat
          label="Bot, since it started"
          value={botPct !== null ? pctSigned(botPct) : '—'}
          note="Change in the practice account's value"
        />
        {benchmarks.slice(0, 3).map((b) => (
          <Stat
            key={b.symbol}
            label={`${benchmarkName(b.symbol)}, same period`}
            value={pctSigned(b.pct)}
            note="If you had just bought and waited"
          />
        ))}
      </div>

      <Card
        title="Is it beating the market?"
        explain="benchmark"
        hint="Every line starts at 100 on the same day, so they can be compared directly even
              though a share, an index and a bitcoin have wildly different prices. Tap or drag
              across the chart to read any date."
      >
        <LineChart
          points={performance.points}
          xKey="ts"
          series={perfSeries}
          baselineValue={100}
          baselineLabel="starting point"
          format={(v) => v.toFixed(1)}
          formatX={shortDate}
          yLabel="Account and benchmarks, indexed to 100 at the start"
          emptyMessage="No history yet. The chart starts filling in after the bot's first few runs."
        />

        <p className="chart-caption">
          {vsBest
            ? vsBest.diff >= 0
              ? `Good reading: the blue line sits above the others. Right now the bot is ${pctSigned(Math.abs(vsBest.diff))} ahead of ${benchmarkName(vsBest.symbol)}.`
              : `The blue line is currently below ${benchmarkName(vsBest.symbol)} by ${pctSigned(Math.abs(vsBest.diff))} — buying that and waiting would have done better so far.`
            : 'Good reading: the blue line sits above the others — that is the bot adding something a simple buy-and-hold would not.'}
        </p>

        {/* Table view: required relief for the light-mode series that sit below 3:1
            against the surface, and the honest fallback when lines converge. */}
        {performance.points.length > 0 && (
          <Details label="the numbers behind this chart">
            <div className="table-scroll scroll-cap">
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    {perfSeries.map((s) => <th key={s.key} className="num">{s.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {[...performance.points].reverse().slice(0, 60).map((p, i) => (
                    <tr key={i}>
                      <td>{dateTime(String(p.ts))}</td>
                      {perfSeries.map((s) => (
                        <td key={s.key} className="num">
                          {typeof p[s.key] === 'number' ? (p[s.key] as number).toFixed(1) : '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Details>
        )}
      </Card>

      <Card
        title="Is it getting better at deciding?"
        explain="rolling20"
        hint="Each point is the average result of the 20 trades finishing up to that date,
              measured in R — the amount the bot set out to risk on each one."
      >
        {rolling.length === 0 ? (
          <Empty title={`This needs 20 finished trades — there are ${overview.closed_trades}`}>
            Until then there is not enough evidence for an average to mean anything, so the
            chart is deliberately left empty rather than showing a shape built from noise.
          </Empty>
        ) : (
          <>
            <LineChart
              points={rolling.map((r) => ({ ts: r.closed_at, expectancy: r.expectancy_r }))}
              xKey="ts"
              series={[{ key: 'expectancy', label: 'Average result', color: 'var(--series-1)' }]}
              baselineValue={0}
              baselineLabel="break-even"
              format={(v) => v.toFixed(2)}
              formatX={shortDate}
              yLabel="Average result per trade, in R"
            />
            <p className="chart-caption">
              Good reading: the line is above the dashed break-even mark and rising. Above the
              line the bot makes money on an average trade; a line that climbs means its
              decisions are improving, which matters more than the level itself.
            </p>
          </>
        )}
      </Card>

      {overview.overall && overview.overall.n > 0 && (
        <Card title="Track record so far">
          <div className="statgrid">
            <Stat
              label="Trades that made money"
              explain="winRate"
              value={`${(overview.overall.win_rate * 100).toFixed(0)}%`}
              note={`${overview.overall.n} finished trades`}
            />
            <Stat
              label="Won per $1 lost"
              explain="profitFactor"
              value={overview.overall.profit_factor !== null ? `$${number(overview.overall.profit_factor)}` : '—'}
              note="Above $1 means it made more than it lost"
            />
            <Stat
              label="Average win"
              value={rValue(overview.overall.avg_win_r)}
              note="Compared with what it risked"
            />
            <Stat
              label="Average loss"
              value={rValue(overview.overall.avg_loss_r)}
              note="Worse than −1.00R means losses ran past the safety net"
            />
          </div>
        </Card>
      )}
    </div>
  );
}
