import React from 'react';

function badgeInfo(ball) {
  if (ball.isWicket) return { label: 'W', cls: 'wicket' };
  if (ball.extraType === 'wide') return { label: `${ball.extraRuns}Wd`, cls: 'extra' };
  if (ball.extraType === 'no_ball') return { label: `${ball.runsOffBat}Nb`, cls: 'extra' };
  if (ball.runsOffBat === 4) return { label: '4', cls: 'four' };
  if (ball.runsOffBat === 6) return { label: '6', cls: 'six' };
  return { label: String(ball.runsOffBat), cls: '' };
}

export default function BallFeed({ balls, loading, error, summary }) {
  return (
    <div style={{ display: 'grid', gap: '1rem' }}>
      {summary && (
        <section className="card" aria-label="Latest innings summary">
          <div className="card-header">
            <h2 className="card-title">
              Innings {summary.innings} Summary &middot; {summary.battingTeam} ({summary.runs}/{summary.wickets})
            </h2>
            <span className="muted">
              {summary.source === 'ai' ? 'AI highlights' : 'Computed facts'}
            </span>
          </div>
          <ul className="summary-list">
            {summary.highlights.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="card" aria-label="Ball-by-ball commentary">
        <div className="card-header">
          <h2 className="card-title">Ball-by-Ball</h2>
          <span className="muted">{balls.length} deliveries</span>
        </div>

        {loading && <p className="empty-state">Loading current innings...</p>}
        {error && (
          <p className="banner banner-error" role="alert">
            {error}
          </p>
        )}
        {!loading && !error && balls.length === 0 && (
          <p className="empty-state">Waiting for the first ball of the innings...</p>
        )}

        <ol className="ball-list" aria-live="polite">
          {[...balls].reverse().map((ball) => {
            const badge = badgeInfo(ball);
            return (
              <li key={ball.seq} className="ball-item">
                <div className={`ball-badge ${badge.cls}`} aria-label={`Outcome ${badge.label}`}>
                  {badge.label}
                </div>
                <div>
                  <div className="ball-head">
                    <span>
                      Ov {ball.score?.overs ?? ball.over} &middot; {ball.bowlerName} to {ball.batterName}
                    </span>
                    <span>#{ball.seq}</span>
                  </div>
                  <p className="ball-text">{ball.commentary}</p>
                </div>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
