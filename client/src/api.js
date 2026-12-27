const TOKEN_KEY = 'krikbuzz_token';
const USER_KEY = 'krikbuzz_user';
const CACHE_MATCH_KEY = 'krikbuzz_cached_match';
const CACHE_SCORECARD_KEY = 'krikbuzz_cached_scorecard';

export function loadAuth() {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const rawUser = localStorage.getItem(USER_KEY);
    if (!token || !rawUser) return null;
    return { token, user: JSON.parse(rawUser) };
  } catch {
    return null;
  }
}

export function saveAuth(token, user) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearAuth() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export function cacheMatchSnapshot(match) {
  try {
    localStorage.setItem(CACHE_MATCH_KEY, JSON.stringify(match));
  } catch {
    // ignore storage quota errors
  }
}

export function loadCachedMatch() {
  try {
    const raw = localStorage.getItem(CACHE_MATCH_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function cacheScorecard(scorecard) {
  try {
    localStorage.setItem(CACHE_SCORECARD_KEY, JSON.stringify(scorecard));
  } catch {
    // ignore storage quota errors
  }
}

export function loadCachedScorecard() {
  try {
    const raw = localStorage.getItem(CACHE_SCORECARD_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function apiRequest(path, { method = 'GET', body, token, onUnauthorized } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));

  if (res.status === 401 && token && onUnauthorized) {
    onUnauthorized();
  }

  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data;
}

export function buildWsUrl(matchId, since) {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({ matchId });
  if (typeof since === 'number' && since >= 0) {
    params.set('since', String(since));
  }
  return `${proto}//${window.location.host}/ws?${params.toString()}`;
}
