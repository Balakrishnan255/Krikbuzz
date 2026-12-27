import React, { useState } from 'react';
import { apiRequest } from '../api.js';

const SUGGESTIONS = [
  'What is the score?',
  'Run rate',
  'Top scorer',
  'Target',
  'Bowler economy',
  'Fours and sixes',
  'Last over',
];

export default function AskPanel({ matchId }) {
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState('');
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const [listening, setListening] = useState(false);

  const SpeechRecognition =
    typeof window !== 'undefined'
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;

  async function ask(qText) {
    const q = qText.trim();
    if (!q) return;
    setQuestion(q);
    setBusy(true);
    setError('');
    try {
      const data = await apiRequest(`/api/matches/${matchId}/ask`, {
        method: 'POST',
        body: { question: q },
      });
      setAnswer(data.answer);
      setSource(data.source);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function startVoice() {
    if (!SpeechRecognition) return;
    const rec = new SpeechRecognition();
    rec.lang = 'en-US';
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript;
      if (transcript) ask(transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  }

  return (
    <section className="card" aria-label="Ask the match">
      <div className="card-header">
        <h2 className="card-title">Ask the Match</h2>
        <span className="muted">DB-verified facts</span>
      </div>

      <div className="chip-row">
        {SUGGESTIONS.map((s) => (
          <button key={s} type="button" className="chip" onClick={() => ask(s)}>
            {s}
          </button>
        ))}
      </div>

      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          ask(question);
        }}
      >
        <label htmlFor="ask-input" className="sr-only">
          Ask a question about the match
        </label>
        <input
          id="ask-input"
          className="input"
          type="text"
          placeholder="Ask about score, stats, economy..."
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        {SpeechRecognition && (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={startVoice}
            aria-label="Ask by voice"
            title="Ask by voice"
            disabled={listening}
          >
            {listening ? '...' : 'Mic'}
          </button>
        )}
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
          {busy ? '...' : 'Ask'}
        </button>
      </form>

      {error && (
        <p className="feedback err" role="alert">
          {error}
        </p>
      )}
      {answer && (
        <div className="ask-answer" aria-live="polite">
          <div>{answer}</div>
          {source && (
            <div className="muted" style={{ marginTop: '0.3rem', fontSize: '0.75rem' }}>
              Query router: {source === 'ai' ? 'AI' : 'Fixed rules'} &middot; Numbers computed from PostgreSQL
            </div>
          )}
        </div>
      )}
    </section>
  );
}
