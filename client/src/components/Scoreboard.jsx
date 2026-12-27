import React from 'react';

export default function Scoreboard({ match, wsStatus, isAdmin, onSimulate, simulating }) {
  if (!match) {
    return (
      <section className="scoreboard" aria-busy="true">
        <p style={{ margin: 0 }}>Loading live match scoreboard...</p>
      </section>
    );
  }

  const ballsLeft = Math.max(0, match.oversPerInnings * 6 - match.legalBalls);
  const runsNeeded = match.target ? Math.max(0, match.target - match.runs) : null;
  const statusLabel =
    match.status === 'live'
      ? 'Live'
      : match.status === 'innings_break'
        ? 'Innings Break'
        : 'Completed';

  return (
    <section className="scoreboard" aria-label="Live scoreboard">
      <div className="score-meta">
        <span>
          {match.title} &middot; Game #{match.gameNo} &middot; Innings {match.innings}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <span className={`status-chip ${match.status === 'live' ? 'live' : ''}`}>
            {statusLabel}
          </span>
          <span className="status-chip" aria-label={`Connection status: ${wsStatus}`}>
            {wsStatus === 'open' ? 'Connected' : wsStatus === 'reconnecting' ? 'Reconnecting' : 'Offline'}
          </span>
        </div>
      </div>

      <div className="score-main">
        <div aria-live="polite">
          <div className="team-name">{match.battingTeam}</div>
          <div className="score-figure">
            {match.runs}/{match.wickets}
          </div>
          <div className="score-sub">
            <span>
              Overs: <strong>{match.overs}</strong> / {match.oversPerInnings}.0
            </span>
            <span>
              RR: <strong>{match.runRate}</strong>
            </span>
            <span>vs {match.bowlingTeam}</span>
          </div>
          {match.target !== null && (
            <div className="target-line">
              {runsNeeded > 0
                ? `Target ${match.target} • Need ${runsNeeded} off ${ballsLeft} balls`
                : `Target ${match.target} chased down!`}
            </div>
          )}
        </div>

        {isAdmin && (
          <button
            type="button"
            className="btn btn-accent"
            onClick={onSimulate}
            disabled={simulating}
          >
            {simulating ? 'Bowling...' : 'Bowl Next Ball'}
          </button>
        )}
      </div>

      <div className="crease-row">
        <div className="crease-group">
          <span>
            <span className="crease-label">Batting:</span>
            <strong>{match.strikerName}*</strong> &amp; {match.nonStrikerName}
          </span>
        </div>
        <div>
          <span className="crease-label">Bowling:</span>
          <strong>{match.bowlerName}</strong>
        </div>
      </div>
    </section>
  );
}
