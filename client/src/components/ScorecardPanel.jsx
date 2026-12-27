import React, { useState } from 'react';

export default function ScorecardPanel({ scorecard, loading }) {
  const [selectedInnings, setSelectedInnings] = useState(null);

  if (loading && !scorecard) {
    return (
      <section className="card" aria-label="Full scorecard">
        <div className="card-header">
          <h2 className="card-title">Scorecard</h2>
        </div>
        <p className="empty-state">Loading scorecard...</p>
      </section>
    );
  }

  const inningsList = scorecard?.innings || [];
  if (inningsList.length === 0) {
    return (
      <section className="card" aria-label="Full scorecard">
        <div className="card-header">
          <h2 className="card-title">Scorecard</h2>
        </div>
        <p className="empty-state">No scorecard data yet for this game.</p>
      </section>
    );
  }

  const active =
    inningsList.find((i) => i.innings === selectedInnings) || inningsList[inningsList.length - 1];

  return (
    <section className="card" aria-label="Full scorecard">
      <div className="card-header">
        <h2 className="card-title">
          Scorecard &middot; Game #{scorecard.gameNo}
        </h2>
        <div className="inn-toggle" role="tablist" aria-label="Select innings scorecard">
          {inningsList.map((inn) => (
            <button
              key={inn.innings}
              type="button"
              role="tab"
              aria-selected={active.innings === inn.innings}
              className={`chip ${active.innings === inn.innings ? 'chip-active' : ''}`}
              onClick={() => setSelectedInnings(inn.innings)}
            >
              Inn {inn.innings}: {inn.battingTeam.split(' ')[0]}
            </button>
          ))}
        </div>
      </div>

      <div className="scorecard-summary">
        <strong>{active.battingTeam}</strong>
        <span>
          <strong>
            {active.runs}/{active.wickets}
          </strong>{' '}
          ({active.overs} ov, RR {active.runRate})
        </span>
      </div>

      <div className="table-wrap">
        <table className="sc-table">
          <caption className="sr-only">{active.battingTeam} batting scorecard</caption>
          <thead>
            <tr>
              <th scope="col">Batter</th>
              <th scope="col" className="num">R</th>
              <th scope="col" className="num">B</th>
              <th scope="col" className="num">4s</th>
              <th scope="col" className="num">6s</th>
              <th scope="col" className="num">SR</th>
            </tr>
          </thead>
          <tbody>
            {active.batters.length === 0 ? (
              <tr>
                <td colSpan={6} className="muted" style={{ textAlign: 'center', padding: '0.8rem' }}>
                  Waiting for first ball...
                </td>
              </tr>
            ) : (
              active.batters.map((bt) => (
                <tr key={bt.name} className={bt.onCrease ? 'row-active' : ''}>
                  <td>
                    <div className="sc-name">
                      {bt.name}
                      {bt.onStrike ? '*' : ''}
                    </div>
                    <div className="sc-sub">{bt.dismissal}</div>
                  </td>
                  <td className="num strong">{bt.runs}</td>
                  <td className="num">{bt.balls}</td>
                  <td className="num">{bt.fours}</td>
                  <td className="num">{bt.sixes}</td>
                  <td className="num">{bt.strikeRate.toFixed(1)}</td>
                </tr>
              ))
            )}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={6} className="sc-foot">
                <span>
                  <strong>Extras:</strong> {active.extras.total} (wd {active.extras.wides}, nb{' '}
                  {active.extras.noBalls})
                </span>
                <span>
                  <strong>Total:</strong> {active.runs}/{active.wickets} ({active.overs} ov)
                </span>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      {active.fallOfWickets.length > 0 && (
        <div className="fow-box">
          <span className="fow-label">Fall of wickets:</span>{' '}
          {active.fallOfWickets
            .map((w) => `${w.score} (${w.batter}, ${w.overs} ov)`)
            .join(' • ')}
        </div>
      )}

      <div className="table-wrap" style={{ marginTop: '0.9rem' }}>
        <table className="sc-table">
          <caption className="sr-only">{active.bowlingTeam} bowling figures</caption>
          <thead>
            <tr>
              <th scope="col">Bowler</th>
              <th scope="col" className="num">O</th>
              <th scope="col" className="num">R</th>
              <th scope="col" className="num">W</th>
              <th scope="col" className="num">Econ</th>
            </tr>
          </thead>
          <tbody>
            {active.bowlers.length === 0 ? (
              <tr>
                <td colSpan={5} className="muted" style={{ textAlign: 'center', padding: '0.8rem' }}>
                  No overs bowled yet.
                </td>
              </tr>
            ) : (
              active.bowlers.map((bw) => (
                <tr key={bw.name}>
                  <td className="sc-name">{bw.name}</td>
                  <td className="num">{bw.overs}</td>
                  <td className="num">{bw.runs}</td>
                  <td className="num strong">{bw.wickets}</td>
                  <td className="num">{bw.economy.toFixed(2)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
