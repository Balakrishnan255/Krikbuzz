import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  apiRequest,
  buildWsUrl,
  cacheMatchSnapshot,
  cacheScorecard,
  clearAuth,
  loadAuth,
  loadCachedMatch,
  loadCachedScorecard,
  saveAuth,
} from './api.js';
import AuthModal from './components/AuthModal.jsx';
import Scoreboard from './components/Scoreboard.jsx';
import ScorecardPanel from './components/ScorecardPanel.jsx';
import BallFeed from './components/BallFeed.jsx';
import PredictionsPanel from './components/PredictionsPanel.jsx';
import ChatPanel from './components/ChatPanel.jsx';
import AskPanel from './components/AskPanel.jsx';

const MATCH_ID = 'demo';
const TABS = [
  { id: 'feed', label: 'Feed' },
  { id: 'scorecard', label: 'Scorecard' },
  { id: 'predict', label: 'Predict' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' },
];

export default function App() {
  const [auth, setAuth] = useState(() => loadAuth());
  const [showAuth, setShowAuth] = useState(false);
  const [authNotice, setAuthNotice] = useState('');

  const [match, setMatch] = useState(() => loadCachedMatch());
  const [scorecard, setScorecard] = useState(() => loadCachedScorecard());
  const [balls, setBalls] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [summary, setSummary] = useState(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [wsStatus, setWsStatus] = useState('reconnecting');
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [simulating, setSimulating] = useState(false);
  const [activeTab, setActiveTab] = useState('feed');

  const lastSeqRef = useRef(null);
  const seenSeqsRef = useRef(new Set());
  const scorecardTimerRef = useRef(null);

  const refreshScorecard = useCallback(async () => {
    try {
      const data = await apiRequest(`/api/matches/${MATCH_ID}/scorecard`);
      setScorecard(data);
      cacheScorecard(data);
    } catch {
      // Keep last cached scorecard when offline or on transient error.
    }
  }, []);

  const scheduleScorecardRefresh = useCallback(() => {
    clearTimeout(scorecardTimerRef.current);
    scorecardTimerRef.current = setTimeout(() => {
      refreshScorecard();
    }, 250);
  }, [refreshScorecard]);

  const handleUnauthorized = useCallback(() => {
    clearAuth();
    setAuth(null);
    setAuthNotice('Your session expired. Please sign in again.');
    setShowAuth(true);
  }, []);

  const openLogin = useCallback((notice = '') => {
    setAuthNotice(notice);
    setShowAuth(true);
  }, []);

  const handleAuthSuccess = useCallback((token, user) => {
    saveAuth(token, user);
    setAuth({ token, user });
    setAuthNotice('');
    setShowAuth(false);
  }, []);

  const handleLogout = useCallback(() => {
    clearAuth();
    setAuth(null);
  }, []);

  // Track online/offline for PWA banner
  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Initial REST snapshot (match info, leaderboard, chat, latest summary)
  useEffect(() => {
    let cancelled = false;
    async function loadInitial() {
      try {
        const [matchData, scData, lbData, chatData, summaryData] = await Promise.all([
          apiRequest('/api/matches'),
          apiRequest(`/api/matches/${MATCH_ID}/scorecard`),
          apiRequest(`/api/matches/${MATCH_ID}/leaderboard`),
          apiRequest(`/api/matches/${MATCH_ID}/chat`),
          apiRequest(`/api/matches/${MATCH_ID}/summary`),
        ]);
        if (cancelled) return;
        const found = matchData.matches?.find((m) => m.id === MATCH_ID) || matchData.matches?.[0];
        if (found) {
          setMatch(found);
          cacheMatchSnapshot(found);
        }
        setScorecard(scData);
        cacheScorecard(scData);
        setLeaderboard(lbData.leaderboard || []);
        setChatMessages(chatData.messages || []);
        setSummary(summaryData.summary || null);
        setLoadError('');
      } catch (err) {
        if (!cancelled) setLoadError(err.message || 'Unable to load match data');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    loadInitial();
    return () => {
      cancelled = true;
    };
  }, []);

  // WebSocket live stream with gap-free reconnect using lastSeq
  useEffect(() => {
    let ws;
    let reconnectTimer;
    let unmounted = false;

    function connect() {
      if (unmounted) return;
      setWsStatus('reconnecting');
      const since = lastSeqRef.current;
      ws = new WebSocket(buildWsUrl(MATCH_ID, since));

      ws.onopen = () => {
        if (!unmounted) {
          setWsStatus('open');
          setLoading(false);
        }
      };

      ws.onmessage = (evt) => {
        let msg;
        try {
          msg = JSON.parse(evt.data);
        } catch {
          return;
        }

        if (msg.type === 'ball') {
          if (seenSeqsRef.current.has(msg.seq)) return;
          seenSeqsRef.current.add(msg.seq);
          if (lastSeqRef.current === null || msg.seq > lastSeqRef.current) {
            lastSeqRef.current = msg.seq;
          }

          setBalls((prev) => {
            // When a new innings or game starts, keep the feed focused on the current innings.
            if (
              prev.length > 0 &&
              (prev[prev.length - 1].gameNo !== msg.gameNo ||
                prev[prev.length - 1].innings !== msg.innings)
            ) {
              return [msg];
            }
            return [...prev, msg];
          });

          setMatch((prev) => {
            if (!prev) return prev;
            const maxBalls = prev.oversPerInnings * 6;
            const nextStatus =
              msg.eventType === 'innings_end'
                ? 'innings_break'
                : msg.eventType === 'match_end'
                  ? 'completed'
                  : 'live';
            const nextOver =
              msg.isLegal && msg.score.legalBalls % 6 === 0 && nextStatus === 'live'
                ? msg.overNo + 1
                : msg.overNo;
            const nextDelivery =
              msg.isLegal && msg.score.legalBalls % 6 === 0 && nextStatus === 'live'
                ? 0
                : msg.deliveryIndex;
            const updated = {
              ...prev,
              status: nextStatus,
              gameNo: msg.gameNo,
              innings: msg.innings,
              battingTeam: msg.battingTeam,
              bowlingTeam: msg.bowlingTeam,
              runs: msg.score.runs,
              wickets: msg.score.wickets,
              legalBalls: Math.min(msg.score.legalBalls, maxBalls),
              overs: msg.score.overs,
              runRate: msg.score.runRate,
              target: msg.score.target,
              currentOver: nextOver,
              deliveryInOver: nextDelivery,
              strikerName: msg.strikerName,
              nonStrikerName: msg.nonStrikerName,
              bowlerName: msg.bowlerName,
              lastSeq: msg.seq,
            };
            cacheMatchSnapshot(updated);
            return updated;
          });
          scheduleScorecardRefresh();
          return;
        }

        if (msg.type === 'commentary') {
          setBalls((prev) =>
            prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b))
          );
          return;
        }

        if (msg.type === 'chat' && msg.message) {
          setChatMessages((prev) =>
            prev.some((m) => m.id === msg.message.id) ? prev : [...prev.slice(-49), msg.message]
          );
          return;
        }

        if (msg.type === 'leaderboard' && Array.isArray(msg.leaderboard)) {
          setLeaderboard(msg.leaderboard);
          return;
        }

        if (msg.type === 'summary' && msg.summary) {
          setSummary(msg.summary);
        }
      };

      ws.onclose = () => {
        if (unmounted) return;
        setWsStatus('reconnecting');
        reconnectTimer = setTimeout(connect, 1800);
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    connect();
    return () => {
      unmounted = true;
      clearTimeout(reconnectTimer);
      clearTimeout(scorecardTimerRef.current);
      ws?.close();
    };
  }, [scheduleScorecardRefresh]);

  async function handleSimulate() {
    if (!auth) return;
    setSimulating(true);
    try {
      await apiRequest(`/api/matches/${MATCH_ID}/simulate`, {
        method: 'POST',
        token: auth.token,
        onUnauthorized: handleUnauthorized,
      });
    } catch (err) {
      setLoadError(err.message);
    } finally {
      setSimulating(false);
    }
  }

  function handleTabKeyDown(e, index) {
    if (e.key === 'ArrowRight') {
      setActiveTab(TABS[(index + 1) % TABS.length].id);
    } else if (e.key === 'ArrowLeft') {
      setActiveTab(TABS[(index - 1 + TABS.length) % TABS.length].id);
    }
  }

  return (
    <div>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className={`brand-dot ${wsStatus !== 'open' ? 'offline' : ''}`} aria-hidden="true" />
            <span>Krikbuzz Live</span>
          </div>
          <div className="topbar-actions">
            {auth ? (
              <>
                <span className="user-pill">
                  <span>{auth.user.name}</span>
                  {auth.user.role === 'admin' && <span className="role-badge">Admin</span>}
                </span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={handleLogout}>
                  Logout
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => openLogin('')}>
                Sign in
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="container">
        {isOffline && (
          <div className="banner banner-warn" role="status">
            You are offline — showing the last cached scorecard snapshot.
          </div>
        )}

        <Scoreboard
          match={match}
          wsStatus={wsStatus}
          isAdmin={auth?.user?.role === 'admin'}
          onSimulate={handleSimulate}
          simulating={simulating}
        />

        <nav className="tabs" role="tablist" aria-label="Match centre sections">
          {TABS.map((t, idx) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={activeTab === t.id}
              tabIndex={activeTab === t.id ? 0 : -1}
              className="tab-btn"
              onClick={() => setActiveTab(t.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="layout">
          <div className="panel-primary">
            <div className={activeTab !== 'scorecard' ? 'mobile-hidden' : ''}>
              <ScorecardPanel scorecard={scorecard} loading={loading} />
            </div>
            <div className={activeTab !== 'feed' ? 'mobile-hidden' : ''}>
              <BallFeed balls={balls} loading={loading} error={loadError} summary={summary} />
            </div>
          </div>

          <div className="panel-secondary">
            <div className={activeTab !== 'predict' ? 'mobile-hidden' : ''}>
              <PredictionsPanel
                match={match}
                leaderboard={leaderboard}
                auth={auth}
                onRequireLogin={openLogin}
                onUnauthorized={handleUnauthorized}
              />
            </div>

            <div className={activeTab !== 'ask' ? 'mobile-hidden' : ''}>
              <AskPanel matchId={MATCH_ID} />
            </div>

            <div className={activeTab !== 'chat' ? 'mobile-hidden' : ''}>
              <ChatPanel
                matchId={MATCH_ID}
                messages={chatMessages}
                auth={auth}
                onRequireLogin={openLogin}
                onUnauthorized={handleUnauthorized}
              />
            </div>
          </div>
        </div>
      </main>

      {showAuth && (
        <AuthModal
          initialNotice={authNotice}
          onSuccess={handleAuthSuccess}
          onClose={() => setShowAuth(false)}
        />
      )}
    </div>
  );
}
