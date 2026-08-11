import type { Run, Trade } from '../api';
import { Card, Empty, Pill, RowList } from '../components';
import {
  ago, dateTime, errorCategory, exitReason, holdLength, prettify, rValue,
  setup as setupOf, shortDate, usd, usdSigned,
} from '../lang';

/** Everything that has already happened: finished trades, then the schedule itself.
 *
 *  Both were tables of six or more columns. As rows they degrade to two stacked lines
 *  on a phone, and the field a reader actually wants — what the bot learned — is on
 *  screen rather than three columns off the right edge.
 */
export function HistoryView({ trades, runs }: { trades: Trade[]; runs: Run[] }) {
  return (
    <div className="stack">
      <Card
        title="Finished trades"
        hint="Newest first. Each one carries the bot's own verdict on how it went — including
              on the ones that worked."
      >
        {trades.length === 0 ? (
          <Empty title="Nothing has been bought and sold yet">
            Once a position closes it appears here with its result, the reason it ended, and
            what the bot concluded from it.
          </Empty>
        ) : (
          <RowList
            items={trades}
            moreLabel="trades"
            renderItem={(t) => <TradeRow key={t.position_id} trade={t} />}
          />
        )}
      </Card>

      <Card
        title="Activity log"
        explain="cycle"
        hint="Every scheduled run, newest first. This is how you tell the bot is actually
              waking up — a long gap here means the schedule has stopped, not that the
              market was quiet."
      >
        {runs.length === 0 ? (
          <Empty title="No runs recorded yet">
            Each scheduled wake-up will be logged here with what it decided and how long it
            took.
          </Empty>
        ) : (
          <RowList
            items={runs}
            initial={8}
            moreLabel="runs"
            renderItem={(r) => <RunRow key={r.run_id} run={r} />}
          />
        )}
      </Card>
    </div>
  );
}

function TradeRow({ trade }: { trade: Trade }) {
  const exit = exitReason(trade.exit_reason);
  const won = (trade.outcome_r ?? 0) >= 0;
  const mistake = trade.error_category && trade.error_category !== 'none'
    ? errorCategory(trade.error_category)
    : null;

  return (
    <div className="row-item">
      <div className="row-main">
        {trade.symbol ?? `Position ${trade.position_id}`}
        <Pill tone={exit.tone}>{exit.label}</Pill>
      </div>
      <div className={`row-value ${won ? 'up' : 'down'}`}>
        {rValue(trade.outcome_r)}
        {typeof trade.outcome_usd === 'number' && (
          <div className="muted" style={{ fontWeight: 500 }}>{usdSigned(trade.outcome_usd)}</div>
        )}
      </div>
      <div className="row-sub">
        {[
          shortDate(trade.closed_at),
          trade.setup ? setupOf(trade.setup).label : null,
          typeof trade.hold_days === 'number' ? `held ${holdLength(trade.hold_days)}` : null,
          mistake ? mistake.label.toLowerCase() : trade.error_category === 'none' ? 'no mistake' : null,
        ].filter(Boolean).join(' · ')}
      </div>
      {trade.lesson && <div className="row-note">{trade.lesson}</div>}
    </div>
  );
}

function RunRow({ run }: { run: Run }) {
  const opened = run.trades_opened ?? 0;
  const closed = run.trades_closed ?? 0;
  const failed = typeof run.exit_code === 'number' && run.exit_code !== 0;

  // Say what happened in words. "0 / 0" in two table columns is technically the same
  // information and tells a casual reader nothing.
  const outcome = failed
    ? 'The run failed'
    : opened === 0 && closed === 0
      ? 'Looked, decided to do nothing'
      : [
        opened > 0 ? `bought ${opened}` : null,
        closed > 0 ? `sold ${closed}` : null,
      ].filter(Boolean).join(', ').replace(/^b/, 'B');

  return (
    <div className="row-item">
      <div className="row-main">
        {outcome}
        {failed && <Pill tone="bad">error {run.exit_code}</Pill>}
      </div>
      <div className="row-value muted" style={{ fontWeight: 500, fontSize: 12.5 }}>
        {ago(run.started_at)}
      </div>
      <div className="row-sub">
        {[
          dateTime(run.started_at),
          prettify(run.cycle),
          typeof run.duration_s === 'number' ? `took ${run.duration_s}s` : null,
          typeof run.equity === 'number' ? `account ${usd(run.equity)}` : null,
        ].filter(Boolean).join(' · ')}
      </div>
      {run.no_trade_reason && (
        <div className="row-note">Did not buy anything: {run.no_trade_reason}</div>
      )}
    </div>
  );
}
