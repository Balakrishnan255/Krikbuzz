# Krikbuzz Live — Architecture

This document explains how **Krikbuzz Live** is designed, how data moves through the system, how concurrency and edge cases are handled, and what breaks first at **100,000 concurrent fans**.

---

## 1. High-Level System Diagram

```mermaid
flowchart LR
  subgraph Client["React + Vite PWA Client"]
    UI["Scoreboard / Feed / Predictions / Chat / Ask"]
    SW["Service Worker + localStorage Snapshot"]
  end

  subgraph Server["Node 22 / Express / ws Server (Horizontally Scalable)"]
    API["REST API (/api/*)"]
    WS["WebSocket Gateway (/ws?matchId&since)"]
    SIM["Single-Leader Simulator (match: demo)"]
    AI["AI Layer (Groq / Gemini + Fallbacks)"]
  end

  subgraph Data["Shared State & Messaging"]
    PG["PostgreSQL\n(source of truth, ball_seq, locks)"]
    RD["Redis / Valkey\n(pub/sub + chat rate limits)"]
  end

  LLM["Groq or Gemini API"]

  UI -- "HTTPS / Bearer JWT" --> API
  UI -- "WSS (reconnect with since=lastSeq)" --> WS
  API --> PG
  API --> RD
  API --> AI
  SIM -- "SELECT ... FOR UPDATE\npg_try_advisory_lock" --> PG
  SIM -- "publish ball / leaderboard / summary" --> RD
  RD -- "subscribe krikbuzz:match:{id}" --> WS
  WS -- "replay missed balls (seq > since)" --> PG
  AI -. "timeout-bounded REST" .-> LLM
```

In production on Render, a single multi-stage [Dockerfile](Dockerfile) builds `client/dist` and serves both the SPA and the `/api/*` + `/ws` endpoints from the same Node 22 process (`server/src/index.js`).

---

## 2. Repository Map

| Path | Responsibility |
| --- | --- |
| `server/src/config.js` | Env loading & defaults (`PORT`, `DATABASE_URL`, `REDIS_URL`, `JWT_*`, `ADMIN_*`, `SIMULATOR_*`, `LLM_*`). |
| `server/src/db/schema.sql` | PostgreSQL schema, `ball_seq` sequence, uniqueness constraints, and indexes. |
| `server/src/db/migrate.js` | Idempotent startup migration runner. |
| `server/src/db/seed.js` | Idempotent admin user seed (from env) and `demo` match seed. |
| `server/src/middleware/auth.js` | JWT signing, Bearer extraction, `requireAuth` (`401`), `requireAdmin` (`403`). |
| `server/src/middleware/rateLimit.js` | Sliding-window rate limiter (`5 / 10s` per user → `429`), Redis sorted-set backed with in-memory fallback. |
| `server/src/cricket/scoring.js` | Pure cricket rules engine (`applyBall`, `prepareNextPhase`, `formatOvers`, `calcRunRate`, template commentary). |
| `server/src/cricket/simulator.js` | Atomic `stepMatch` transaction, PostgreSQL advisory lock leader loop, and `onBallRecorded` hooks. |
| `server/src/cricket/predictions.js` | Race-safe `placePrediction`, over scoring (`10` exact / `3` neighboring / `0`), and leaderboard query. |
| `server/src/realtime/pubsub.js` | Real Redis/Valkey pub/sub client pair (with TLS & bounded initial connect timeout) + memory bus for tests/fallback. |
| `server/src/realtime/ws.js` | `/ws?matchId=<id>&since=<seq>` room manager with replay-then-live buffering and deduplication. |
| `server/src/ai/` | `client.js` (Groq/Gemini REST), `commentary.js`, `moderation.js`, `ask.js` (fixed-intent router), `summary.js`. |
| `client/src/` | Mobile-first React + Vite UI, offline PWA shell (`public/sw.js`, `manifest.webmanifest`), Voice "Ask". |
| `server/tests/` | Unit & integration tests (Node built-in test runner, `--test-concurrency=1`). |
| `server/scripts/loadtest.js` | Standalone 50-client WebSocket latency test. |

---

## 3. Data Model (PostgreSQL)

Key design choices in `server/src/db/schema.sql`:

- **`ball_seq` (global PostgreSQL `SEQUENCE`)**: Assigns a strictly increasing `seq` to every ball across all games and innings. It **never resets** when the demo match loops.
- **`matches`**: Holds the live state for each match (`status`, `game_no`, `innings`, `target`, `runs`, `wickets`, `legal_balls`, `current_over`, `delivery_in_over`, striker/non-striker/bowler indices, `last_seq`).
  - `current_over` is **1-indexed** (`>= 1`).
  - `status` is one of `'live' | 'innings_break' | 'completed'`.
- **`balls`**: Immutable delivery log keyed by `seq`.
  - Unique constraint: `(match_id, game_no, innings, over_no, delivery_index)` prevents duplicate deliveries across retries or loops.
  - Indexes: `(match_id, seq)` for fast `?since=<seq>` replays, and `(match_id, game_no, innings, seq)` for first-time current-innings loads.
- **`predictions`**: Unique constraint `(user_id, match_id, game_no, innings, over_no)` guarantees **one prediction per fan per over** and avoids cross-loop clashes via `game_no`.
- **`chat_messages`**: Persisted fan chat ordered by `(match_id, created_at DESC)`.
- **`innings_summaries`**: Unique `(match_id, game_no, innings)` storing computed `facts` (JSONB), 3 `highlights` (JSONB), and `source` (`'ai' | 'template'`).
- **`users`**: Unique lowercase `email`, bcrypt `password_hash`, and `role` (`'fan' | 'admin'`). Signup always hardcodes `'fan'`.

---

## 4. Core Flows

### 4.1 Single-Leader Simulator & Looping
- On each tick (`SIMULATOR_INTERVAL_MS`, default `2500ms`), an instance calls `pg_try_advisory_lock(928374651)` on a dedicated PostgreSQL connection.
- Only one instance across an entire fleet acquires the lock and runs `stepMatch('demo')`. If the leader crashes, PostgreSQL automatically releases the session lock so another instance takes over.
- State transitions inside `stepMatch`:
  1. `innings 1` ends (10 wickets or max overs) → ball saved with `event_type = 'innings_end'`, match moves to `status = 'innings_break'` with `target = runs + 1`.
  2. Next tick from `innings_break` → starts `innings 2` and bowls ball 1 immediately.
  3. `innings 2` ends (chase reached, 10 wickets, or max overs) → ball saved with `event_type = 'match_end'`, match moves to `status = 'completed'`.
  4. Next tick from `completed` → increments `game_no`, resets counters, swaps teams back, and bowls ball 1 of the new game while `seq` keeps rising.

### 4.2 Gap-Free, Duplicate-Free WebSocket Reconnect

```mermaid
sequenceDiagram
  participant C as Client
  participant WS as WS Server (Instance B)
  participant RD as Redis Pub/Sub
  participant PG as PostgreSQL

  C->>WS: Connect /ws?matchId=demo&since=42
  WS->>RD: 1. Subscribe krikbuzz:match:demo (replaying=true, buffer=[])
  WS->>PG: 2. SELECT * FROM balls WHERE seq > 42 ORDER BY seq ASC
  Note over RD,WS: Live ball seq=45 arrives mid-query -> pushed into buffer
  PG-->>WS: Rows [43, 44, 45]
  WS-->>C: 3. Send [43, 44, 45] (lastSentSeq=45)
  WS->>WS: 4. Drain buffer sorted by seq; skip seq <= lastSentSeq
  Note over WS: seq=45 skipped (duplicate), replaying=false
  RD-->>WS: Live ball seq=46
  WS-->>C: 5. Send 46 (lastSentSeq=46)
```

- **First-time visitors** connect without `since`, so both `GET /api/matches/:id/balls` and `/ws` return **only the current innings** (`game_no` + `innings`) instead of full match history.
- **Reconnecting clients** pass `since=<lastSeq>`, so they receive every missed ball after `lastSeq` across all innings and games, in ascending `seq` order, before live frames.
- Checking `event.seq > lastSentSeq` handles rolled-back sequence gaps cleanly without expecting contiguous `+1` IDs.

### 4.3 Race-Free Over Predictions
Both `stepMatch` (bowling ball 1 of an over) and `placePrediction` lock the same `matches` row with `SELECT ... FOR UPDATE` inside a database transaction:
- If `delivery_in_over === 0`, the current over has not started yet and accepts predictions.
- If `delivery_in_over > 0`, ball 1 has already been bowled, so only `current_over + 1` is open.
- Because both operations serialize on the row lock, a prediction racing ball 1 either commits cleanly *before* ball 1 (`201`) or sees `delivery_in_over > 0` and is rejected (`409`).
- When an over completes (or an innings finishes early), `scoreOverPredictions` awards `10` (exact bucket), `3` (neighboring bucket), or `0`, then publishes `{ type: 'leaderboard', leaderboard }` to all connected clients.

### 4.4 Chat Moderation & Rate Limiting
1. Require Bearer JWT (`401` if missing/expired).
2. Sliding-window rate limit check **before** calling AI (`5` messages / `10s` per user → `429`), protecting LLM quota from spam bursts.
3. Fast regex word-list check (with word boundaries so normal words like `"classic"` pass).
4. Optional Groq/Gemini moderation check (`{"allow": boolean, "reason": "..."}`) with timeout fallback to the word-list verdict (`422` if blocked).
5. Insert into `chat_messages` and publish `{ type: 'chat', message }` via pub/sub.

### 4.5 Grounded AI Design
Every AI feature has a strict timeout (`LLM_TIMEOUT_MS`), never blocks the live ball feed, and degrades gracefully when `LLM_PROVIDER=none` or the API fails:

| Feature | How It Stays Grounded | Fallback |
| --- | --- | --- |
| **Ball Commentary** | Runs asynchronously after the ball is broadcast; receives *only* that ball's JSON facts. Updates `balls.commentary` and emits `{ type: 'commentary', seq, commentary }`. | `buildTemplateCommentary(ball)` |
| **Chat Moderation** | Word-list runs first; LLM returns strict allow/block JSON. | Word-list verdict |
| **Ask the Match** | LLM only picks an intent from a fixed allowlist (`top_scorer`, `player_stats`, `wickets`, `bowler_economy`, `boundaries`, `score`, `run_rate`, `target`, `last_over`, `unsupported`) plus an optional roster-validated player name. **All numbers are computed in code from PostgreSQL.** | Deterministic keyword router + refusal message |
| **Innings Summary** | Stats are computed first in JS/SQL (`computeInningsFacts`); LLM only rewrites those exact facts into 3 short highlight sentences. | 3 template highlights from the same computed facts |

---

## 5. Security & Auth Model
- Passwords hashed with `bcryptjs` (cost factor `10`).
- Signup ignores any client-supplied `role` and always assigns `'fan'`.
- Admin account is created/updated exclusively from `ADMIN_EMAIL` / `ADMIN_PASSWORD` during seed.
- JWT Bearer auth validated on protected routes; expired/invalid tokens return `401` and the client clears local storage and opens the login modal with an expiry notice.
- `POST /api/matches/:id/simulate` enforces `role === 'admin'` (`403` for fans).
- All SQL queries use parameterized placeholders (`$1`, `$2`, ...).
- Automatic TLS/SSL support for Render PostgreSQL (`sslmode=require` / `.render.com`) and Redis (`rediss://`).

---

## 6. Key Trade-offs

| Decision | Benefit | Trade-off |
| --- | --- | --- |
| **Single-service Docker deploy** (Express serves `client/dist`) | Zero CORS/routing friction, single Render web service, simple local/prod parity | UI and API scale together rather than independently on a CDN |
| **PostgreSQL advisory lock** for simulator leadership | Zero extra coordination infra; lock auto-releases on crash | Couples leader election to the primary Postgres connection |
| **Row lock (`SELECT ... FOR UPDATE`)** on `matches` | Simple, provably race-free predictions vs. ball 1 inside one ACID transaction | Contention rises on a single match row at massive burst concurrency (see #5 below) |
| **Scorecard & Ask computed on demand from `balls`** | Single source of truth; impossible for stats/scorecard to drift out of sync | Slightly more read CPU at scale (mitigated by caching/read replicas) |
| **Deterministic fallbacks for every AI feature** | Live feed never blocks or breaks when `LLM_API_KEY` is absent or rate-limited | Fallback commentary/routing is less expressive than a live LLM |

---

## 7. What Breaks First at 100,000 Fans?

Ranked by what hits its limit first:

1. **WebSocket fan-out on a single Node process (~10k–30k open sockets)**
   - Memory, file descriptors, and per-event writes saturate one event loop.
   - *Next step:* Horizontally scale stateless WS gateway pods behind a WebSocket-aware load balancer, connected through Redis Sharded Pub/Sub (or NATS JetStream), pre-serializing each broadcast frame once per room.
2. **Reconnect read storms against PostgreSQL**
   - After a big wicket or brief mobile drop, tens of thousands of clients calling `/ws?since=X` hit `balls` simultaneously.
   - *Next step:* Add PgBouncer, read replicas, a **Redis ring-buffer** holding the latest ~200 balls / current innings (serving 99% of reconnects from RAM), and client-side jittered exponential backoff.
3. **LLM quota & latency**
   - Per-user LLM calls saturate provider rate limits quickly.
   - *Next step:* Commentary and innings summaries are already generated **once per event** (never per viewer). Add short-TTL response caching for identical "Ask" intents and keep deterministic fallbacks enabled.
4. **Chat broadcast amplification**
   - Active chat across 100k viewers creates $O(N^2)$ frame writes.
   - *Next step:* Shard chat into sub-rooms, batch outbound messages (e.g., 250ms coalesced frames), and enforce `ws.bufferedAmount` backpressure for slow clients.
5. **Hot row lock on `matches` for prediction bursts**
   - Predictions peak right before an over starts, contending on `SELECT ... FOR UPDATE`.
   - *Next step:* Gate prediction windows with an atomic Redis Lua script / cached epoch key so locked/duplicate requests are rejected before touching PostgreSQL.
