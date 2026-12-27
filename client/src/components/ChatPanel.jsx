import React, { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../api.js';

export default function ChatPanel({
  matchId,
  messages,
  auth,
  onRequireLogin,
  onUnauthorized,
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef(null);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages.length]);

  async function handleSend(e) {
    e.preventDefault();
    if (!auth) {
      onRequireLogin('Sign in to join the live fan chat.');
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/api/matches/${matchId}/chat`, {
        method: 'POST',
        token: auth.token,
        onUnauthorized,
        body: { text: trimmed },
      });
      setText('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-label="Live fan chat">
      <div className="card-header">
        <h2 className="card-title">Fan Chat</h2>
        <span className="muted">5 msgs / 10s</span>
      </div>

      <ul ref={listRef} className="chat-list" aria-live="polite">
        {messages.length === 0 ? (
          <li className="muted">No messages yet. Cheer your team!</li>
        ) : (
          messages.map((m) => (
            <li key={m.id} className="chat-msg">
              <span className="chat-author">{m.userName}</span>
              <span>{m.text}</span>
            </li>
          ))
        )}
      </ul>

      <form className="inline-form" onSubmit={handleSend}>
        <label htmlFor="chat-input" className="sr-only">
          Send a chat message
        </label>
        <input
          id="chat-input"
          className="input"
          type="text"
          maxLength={280}
          placeholder={auth ? 'Say something nice...' : 'Sign in to chat...'}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
          Send
        </button>
      </form>

      {error && (
        <p className="feedback err" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
