import type { ReactNode } from 'react';
import type { Overview, Performance, Position, Trade } from '../api';
import { Card, Details, Empty, Pill, RiskMeter, Stat } from '../components';
import {
  HEALTH_LABEL, activitySentence, benchmarkName, dollarsPerR, growth, health,
  positionEconomics,
} from '../derive';
import {
  ago, holdLength, pctSigned, rValue, setup as setupOf, signal, usd, usdSigned,
} from '../lang';

/** The landing view: what is happening right now, in sentences before numbers.
 *
 *  Someone who does not trade should be able to answer "is this thing working and what
 *  is it doing" from this screen alone, without scrolling into the statistics.
 */
export function NowView(
  { overview, positions, performance, trades }: {
    overview: Overview;
    positions: Position[];
    performance: Performance;
    trades: Trade[];
  },
) {
  const state = health(overview.portfolio.ts);
  const { botPct, vsBest } = growth(performance);
  const perR = dollarsPerR(trades);
  const expectancy = overview.rolling20_latest;

  const totalPnl = positions.reduce((sum, p) => sum + (p.unrealized_pnl ?? 0), 0);

  return (
    <div className="stack">
      <Card>
        <div className="status">
          <div>
            <div className="status-meta" style={{ marginBottom: 8 }}>
              <span>
                <span className={`dot ${state}`} />
                {HEALTH_LABEL[state]}
              </span>
              <span>Updated {ago(overview.portfolio.ts)}</span>
            </div>

            <div className="status-headline">
              {usd(overview.portfolio.equity)}
              {botPct !== null && (
                <>
                  {' '}
                  <span style={{ fontSize: '0.62em' }} className={botPct >= 0 ? 'up' : 'down'}>
                    {pctSigned(botPct)}
                  </span>
                </>
              )}
            </div>
            <p className="status-sub">
              Practice-account value
              {botPct !== null ? ', and how it has moved since the bot started.' : '.'}
            </p>
          </div>

          <p className="status-sub">{activitySentence(overview, positions)}</p>

          {vsBest && (
            <p className="status-sub">
              {vsBest.diff >= 0
                ? `That is ${pctSigned(Math.abs(vsBest.diff))} better than simply buying ${benchmarkName(vsBest.symbol)} and waiting.`
                : `Simply buying ${benchmarkName(vsBest.symbol)} and waiting would have done ${pctSigned(Math.abs(vsBest.diff))} better.`}
            </p>
          )}
        </div>
      </Card>

      <div className="statgrid">
        {/* The lead number is the improvement metric, not the account value — a rising
            market lifts a bad bot, so this is what actually answers "is it working".
            It is stated in R because that is the bot's own unit, and immediately
            translated into money because R means nothing to most readers. */}
        <Stat
          hero
          label="Average result per trade"
          explain="expectancy"
          value={expectancy !== null ? rValue(expectancy) : 'Not yet known'}
          delta={
            expectancy !== null && overview.rolling20_prev !== null
              ? `${expectancy - overview.rolling20_prev >= 0 ? 'Improving' : 'Slipping'} — was ${rValue(overview.rolling20_prev)} over the previous 20`
              : null
          }
          deltaTone={
            expectancy !== null && overview.rolling20_prev !== null
              ? (expectancy - overview.rolling20_prev >= 0 ? 'good' : 'bad')
              : 'neutral'
          }
          note={
            expectancy !== null
              ? [
                perR ? `About ${usdSigned(expectancy * perR)} per trade` : null,
                'Averaged over the last 20 finished trades. Above zero means it makes money over time.',
              ].filter(Boolean).join(' · ')
              : `Needs 20 finished trades to mean anything — ${overview.closed_trades} so far.`
          }
        />

        <Stat
          label="Currently holding"
          value={String(overview.portfolio.open_positions ?? positions.length)}
          note={positions.length > 0 ? `${usdSigned(totalPnl)} unrealised` : 'Aiming for 5 to 8'}
        />
        <Stat
          label="Spare cash"
          value={usd(overview.portfolio.cash)}
          note="Money not committed to anything"
        />
        <Stat
          label="Finished trades"
          value={String(overview.closed_trades)}
          explain="evidence"
          note={overview.overall ? `${(overview.overall.win_rate * 100).toFixed(0)}% of them made money` : 'None closed yet'}
        />
        <Stat
          label="Closed today"
          value={overview.realized_r_today !== 0 ? rValue(overview.realized_r_today) : 'Nothing'}
          valueTone={
            overview.realized_r_today > 0 ? 'good'
              : overview.realized_r_today < 0 ? 'bad' : 'neutral'
          }
          note={[
            overview.realized_r_today !== 0 && perR
              ? usdSigned(overview.realized_r_today * perR)
              : null,
            overview.last_run ? `last run ${ago(overview.last_run.started_at)}` : 'no runs recorded',
          ].filter(Boolean).join(' · ')}
        />
      </div>

      <h2 className="section-title">
        {positions.length > 0 ? `Open positions (${positions.length})` : 'Open positions'}
      </h2>

      {positions.length === 0 ? (
        <Card>
          <Empty title="Nothing is being held right now">
            Positions appear here the moment the bot buys something. Each one shows what it
            paid, what it stands to win or lose, and the reasoning it recorded at the time.
          </Empty>
        </Card>
      ) : (
        <div className="pos-list">
          {positions.map((p) => <PositionCard key={p.position_id} position={p} />)}
        </div>
      )}

      <Card title="How this works">
        <p className="hint" style={{ marginBottom: 0 }}>
          On a schedule, an AI agent looks at the market, ranks what it sees and decides
          whether to buy. Every purchase is recorded with the reason behind it and the
          specific thing that would prove it wrong. When a position closes, the agent
          grades its own decision and files the mistake under a fixed set of categories.
          The point is not the money — it is whether the decisions get measurably better
          over time. This runs on a practice account, so no real money is at stake, and
          this page can only read: nothing here can place or close a trade.
        </p>
      </Card>
    </div>
  );
}

/** One open position, told as: what it is, how it is doing, why it was bought.
 *
 *  The old table put eight columns behind a horizontal scrollbar on a phone, with the
 *  thesis — the most valuable field the bot records — pushed furthest off-screen. */
function PositionCard({ position }: { position: Position }) {
  const e = positionEconomics(position);
  const tone = e.pnl > 0 ? 'up' : e.pnl < 0 ? 'down' : '';
  const kind = setupOf(position.setup);

  return (
    <article className="pos">
      <div className="pos-head">
        <div>
          <div className="pos-symbol">
            {position.symbol ?? `Position ${position.position_id}`}
            {!e.isLong && <Pill tone="neutral">betting it falls</Pill>}
          </div>
          <div className="pos-sub">
            {position.setup ? `${kind.label} · ` : ''}
            {e.daysHeld !== null ? `held ${holdLength(e.daysHeld)}` : 'just opened'}
            {position.amount ? ` · ${usd(position.amount)} in` : ''}
          </div>
        </div>
        <div className={`pos-pnl ${tone}`}>
          {usdSigned(e.pnl)}
          {e.pnlPct !== null && <span className="pct">{pctSigned(e.pnlPct * 100)}</span>}
        </div>
      </div>

      {e.lossAtStop !== null && e.gainAtTarget !== null && (
        <RiskMeter pnl={e.pnl} lossAtStop={e.lossAtStop} gainAtTarget={e.gainAtTarget} />
      )}

      {position.thesis && <p className="pos-thesis">{position.thesis}</p>}

      <Details label="the full reasoning">
        <dl className="kv">
          {position.invalidation && (
            <Row label="What would prove it wrong">{position.invalidation}</Row>
          )}
          {kind.blurb && <Row label="Type of trade">{kind.blurb}</Row>}
          {typeof position.conviction === 'number' && (
            <Row label="Confidence when bought">
              {position.conviction} out of 5
            </Row>
          )}
          {position.signals && position.signals.length > 0 && (
            <Row label="What it noticed">
              <span className="chips">
                {position.signals.map((s) => <span className="chip" key={s}>{signal(s)}</span>)}
              </span>
            </Row>
          )}
          <Row label="Bought at">{position.open_rate ?? '—'}</Row>
          <Row label="Sells automatically if it falls to">
            {position.stop_loss ?? position.stop ?? 'no safety net set'}
          </Row>
          <Row label="Sells automatically if it rises to">
            {position.take_profit ?? position.target ?? 'no target set'}
          </Row>
          {typeof position.expected_hold_days === 'number' && (
            <Row label="Expected to hold for">{holdLength(position.expected_hold_days)}</Row>
          )}
          {position.rules_applied && position.rules_applied.length > 0 && (
            <Row label="Own rules applied">{position.rules_applied.join(', ')}</Row>
          )}
          <Row label="Opened">{position.opened_at ? ago(position.opened_at) : '—'}</Row>
        </dl>
      </Details>
    </article>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}
