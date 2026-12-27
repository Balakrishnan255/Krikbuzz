import React, { useState } from 'react';
import { apiRequest } from '../api.js';

const BUCKETS = ['0-5', '6-10', '11+'];

function computeNextOpenOver(match) {
  if (!match || match.status === 'completed') return null;
  if (match.status === 'innings_break') return { innings: 2, over: 1 };
  if (match.deliveryInOver === 0) return { innings: match.innings, over: match.currentOver };
  const next = match.currentOver + 1;
  if (next > match.oversPerInnings) {
    return match.innings === 1 ? { innings: 2, over: 1 } : null;
  }
  return { innings: match.innings, over: next };
}

export default function PredictionsPanel({
  match,
  leaderboard,
  auth,
  onRequireLogin,
  onUnauthorized,
}) {
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const open = computeNextOpenOver(match);

  async function submitPrediction(bucket) {
    if (!auth) {
      onRequireLogin('Sign in to predict runs in the next over.');
      return;
    }
    if (!open) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiRequest(`/api/matches/${match.id}/predictions`, {
        method: 'POST',
        token: auth.token,
        onUnauthorized,
        body: { innings: open.innings, over: open.over, bucket },
      });
      setSelected(bucket);
      setFeedback({
        ok: true,
        text: `Locked in "${bucket}" for Innings ${open.innings}, Over ${open.over}.`,
      });
    } catch (err) {
      setFeedback({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-label="Over predictions and leaderboard">
      <div className="card-header">
        <h2 className="card-title">Predict Next Over</h2>
        <span className="muted">10 pts exact &middot; 3 pts close</span>
      </div>

      {open ? (
        <>
          <p className="muted" style={{ marginTop: 0 }}>
            Runs in <strong>Innings {open.innings}, Over {open.over}</strong>
          </p>
          <div className="bucket-grid" role="group" aria-label="Prediction run buckets">
            {BUCKETS.map((b) => (
              <button
                key={b}
                type="button"
                className={`bucket-btn ${selected === b ? 'selected' : ''}`}
                disabled={busy}
                onClick={() => submitPrediction(b)}
              >
                {b}
              </button>
            ))}
          </div>
        </>
      ) : (
        <p className="muted" style={{ marginTop: 0 }}>
          Match finished — waiting for the next game to open predictions.
        </p>
      )}

      {feedback && (
        <p className={`feedback ${feedback.ok ? 'ok' : 'err'}`} role="status">
          {feedback.text}
        </p>
      )}

      <hr style={{ border: 'none', borderTop: '1px solid var(--line)', margin: '0.9rem 0' }} />

      <div className="card-header" style={{ marginBottom: '0.35rem' }}>
        <h3 className="card-title" style={{ fontSize: '0.92rem' }}>
          Live Leaderboard
        </h3>
      </div>

      {leaderboard.length === 0 ? (
        <p className="muted" style={{ margin: '0.25rem 0 0' }}>
          No scored predictions yet. Be the first!
        </p>
      ) : (
        <ol className="leaderboard-list">
          {leaderboard.slice(0, 10).map((entry, idx) => (
            <li key={entry.userId} className="lb-row">
              <span>
                <strong>#{idx + 1}</strong> {entry.name}{' '}
                <span className="muted">({entry.exactHits} exact)</span>
              </span>
              <span className="lb-points">{entry.points} pts</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
