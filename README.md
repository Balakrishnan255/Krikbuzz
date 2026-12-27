# Krikbuzz Live

Mobile-first, real-time cricket match centre with AI commentary, moderated fan chat, race-safe over predictions, DB-grounded "Ask the match", and automated innings summaries. Built on **Node 22, Express, `ws`, PostgreSQL, Redis pub/sub, React + Vite**, and **Groq or Gemini** (configurable via environment variables).

---

## Features

- **Auth & Roles:** Bcrypt-hashed passwords, JWT Bearer auth, `fan` / `admin` enforced server-side. Signup always creates a `fan`; admin is seeded from environment variables.
- **Single-Leader Simulator:** Drives match `demo` every `2.5s`, looping forever across innings and games. `seq` comes from a PostgreSQL sequence and never resets; `game_no` prevents clashes across loops. A PostgreSQL advisory lock (`pg_try_advisory_lock`) ensures only one simulator runs across any number of server instances.
- **Live Scoreboard:** Runs, wickets, overs (legal balls only), run rate, wides, no-balls, strike rotation, all out, and completed chases.
- **Gap-Free WebSocket Reconnect:** `/ws?matchId=<id>&since=<seq>` subscribes to Redis pub/sub *before* querying PostgreSQL, replays missed balls in ascending `seq`, drains buffered live events with `seq > lastSentSeq`, and keeps deduplicating in live mode — zero gaps or duplicates even across instances.
- **First-Time Load Efficiency:** Without `?since=`, both REST and WebSocket return only the current innings (`game_no` + `innings`). With `?since=<seq>`, `GET /api/matches/:id/balls?since=<seq>` always returns every ball after `seq`.
- **Race-Safe Predictions & Leaderboard:** Next-over only (`0-5`, `6-10`, `11+`), locked when ball 1 is bowled via `SELECT ... FOR UPDATE` on the `matches` row, one per fan per over via DB unique constraint. Scoring: `10` exact, `3` neighboring, `0` otherwise. Live leaderboard pushes via pub/sub.
- **Realtime Fan Chat:** Sliding-window rate limit (`5` messages / `10s` per user → `429`, Redis sorted-set backed across instances with in-memory fallback) and AI moderation with word-list fallback (`422`).
- **Grounded AI (Groq or Gemini):**
  - **Commentary:** Async, non-blocking 1-line commentary from *only* that ball's data (template fallback).
  - **Ask the Match:** LLM selects strictly from fixed intents (`score`, `run_rate`, `target`, `last_over`, `top_scorer`, `player_stats`, `wickets`, `bowler_economy`, `boundaries`, `unsupported`). Every number is computed in code from PostgreSQL.
  - **Innings Summary:** 3 highlight sentences built strictly from computed innings facts when an innings ends.
- **Bonus Included:** Installable PWA shell (`manifest.webmanifest` + `sw.js`) with offline last-scorecard caching and browser Voice "Ask" (Web Speech API).

---

## API Contract

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Returns `{"status":"ok"}` |
| `POST` | `/api/auth/signup` | Public | `{email,password,name}` → `{token,user}` (always `role: "fan"`) |
| `POST` | `/api/auth/login` | Public | `{email,password}` → `{token,user}` |
| `GET` | `/api/matches` | Public | Lists matches with live scoreboard state |
| `GET` | `/api/matches/:id/scorecard` | Public | Full batting, bowling, extras & fall of wickets per innings (current game) |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public | `{balls:[...]}` — all balls after `seq` (or current innings if omitted) |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Public | JSON frames with `"type":"ball"` and increasing integer `"seq"` |
| `POST` | `/api/matches/:id/predictions` | Bearer | `{innings,over,bucket}` (`"0-5"`, `"6-10"`, `"11+"`) |
| `GET` | `/api/matches/:id/leaderboard` | Public | Live prediction points leaderboard |
| `POST` | `/api/matches/:id/chat` | Bearer | `{text}` (`429` rate limit, `422` moderation) |
| `POST` | `/api/matches/:id/ask` | Public | `{question}` → `{answer}` |
| `POST` | `/api/matches/:id/simulate` | Admin | Advances match by 1 ball immediately |

---

## Live Demo & Test Logins

- **Live URL:** https://krikbuzz-live-ah29.onrender.com (Render Free tier — first wake-up after sleep may take ~50s)
- **Fan account:** Click **Sign in → Create account** (or `POST /api/auth/signup`) to create a fan account immediately. Signup always assigns `role: "fan"`.
- **Admin account (local `.env.example` defaults):**
  - Email: `admin@krikbuzz.local`
  - Password: `admin-change-me`
  - On **Render**, `ADMIN_PASSWORD` is auto-generated securely (`generateValue: true` in `render.yaml`); view/rotate it in the Render dashboard under **Environment** (never committed to Git).

---

## Feature Status

| Feature | Status | Notes |
| --- | --- | --- |
| Auth (`signup`, `login`, logout, expired JWT) | Done | `fan`/`admin` server-enforced, bcrypt hashes, Bearer JWT |
| Continuous `demo` simulator + single-leader lock | Done | Every `2.5s`, monotonic `seq`, `game_no` rollover, `pg_try_advisory_lock` |
| Live scoreboard & full batting/bowling scorecard | Done | Wides, no-balls, strike rotation, all out, chase, FoW, extras |
| WebSocket + Redis/Valkey pub/sub reconnect | Done | Replay-then-live buffering, zero gaps/duplicates, verified live on Render |
| First-time load current innings only | Done | `GET /api/matches/:id/balls` & `/ws` scope to current innings unless `since` is passed |
| Race-safe over predictions & live leaderboard | Done | `SELECT ... FOR UPDATE`, DB unique constraint, `10`/`3`/`0` scoring |
| Realtime fan chat (`429` rate limit, `422` moderation) | Done | Redis sorted-set `5/10s` limiter + word-list/AI moderation |
| AI commentary, Ask the match & 3-highlight summary | Done | Grounded in DB facts with template/rule fallbacks; set `LLM_API_KEY` on Render for live Groq/Gemini |
| Responsive accessible UI | Done | Mobile-first tabs, keyboard nav, `aria-live`, loading/empty/error states |
| Automated tests & 50-client load test | Done | `25/25` unit/contract tests passing; 50 WS clients max `73ms` locally |
| **Bonus:** Offline scorecard PWA | Done | `manifest.webmanifest`, `sw.js`, `localStorage` snapshot |
| **Bonus:** Voice "Ask" | Done | Browser Web Speech API (`SpeechRecognition`) button when supported |
| **Bonus:** Wicket push notifications | Not started | Optional future enhancement |

---

## AI Usage Log

Built with assistance from **Antigravity** (AI coding assistant):
- **Used for:** Scaffolding the monorepo structure, PostgreSQL schema/migrations, pure cricket scoring engine, WebSocket replay-then-live buffering, prediction row-locking, React + Vite UI components, Docker/Render deployment config, test suites, load test script, and documentation (`README.md`, `ARCHITECTURE.md`).
- **Bugs caught & fixed during verification:**
  - Parallel `node --test` DB collisions fixed with `--test-concurrency=1`.
  - Chat rate-limit vs. moderation test order fixed to verify `429` protects LLM quota from spam.
  - `node-redis` infinite startup retry fixed with bounded `connectTimeout` + fallback so startup never hangs.
  - Render PostgreSQL SSL and Valkey `rediss://` TLS auto-detection added to `pool.js` and `pubsub.js`.
  - Live production smoke tests verified via HTTP and WSS against Render (`https://krikbuzz-live-ah29.onrender.com`).

---

## Quick Start (Local)

```bash
cp .env.example .env
docker compose up -d          # Starts PostgreSQL 16 + Redis 7
npm run install:all
npm run migrate && npm run seed
npm run dev:server            # http://localhost:4000
npm run dev:client            # http://localhost:5173 (proxies /api & /ws)
```

### Environment Variables

See [`.env.example`](.env.example). Key AI settings:
- `LLM_PROVIDER`: `groq`, `gemini`, or `none` (uses fast deterministic fallbacks when `none`).
- `LLM_API_KEY`: Your Groq or Gemini API key.
- `LLM_MODEL`: Optional override (defaults to `llama-3.1-8b-instant` for Groq, `gemini-2.0-flash` for Gemini).

---

## Tests & Load Test

```bash
npm test            # Unit + contract tests (auth, scoring, simulator, WS, predictions, chat, AI)
npm run build       # Production Vite client build
npm run loadtest    # Connects 50 WS clients and verifies < 1s delivery of a live ball
```

---

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for full Mermaid diagrams, data model constraints, WebSocket reconnect sequence, prediction locking, AI grounding, trade-offs, and scaling analysis.

```text
React + Vite Client (PWA)
   │  REST (/api/*) + WebSocket (/ws?matchId=demo&since=<seq>)
   ▼
Node 22 / Express / ws  (scalable horizontally)
   ├── PostgreSQL 16 (source of truth, monotonic ball_seq, game_no, row locks, advisory lock)
   ├── Redis 7       (pub/sub fan-out across instances + sliding-window chat rate limits)
   └── AI Provider   (Groq / Gemini REST with strict timeouts & deterministic fallbacks)
```

### Deployment (Render)

1. Push this repo to GitHub.
2. In Render, create a **Blueprint** from [`render.yaml`](render.yaml) — or link the repo as a **Docker** Web Service pointing to [`Dockerfile`](Dockerfile) (which builds `client/dist` and serves both the UI and API/WS on one port).
3. Attach a managed **PostgreSQL** (`DATABASE_URL`) and **Redis** (`REDIS_URL`).
4. Set `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and optionally `LLM_PROVIDER` / `LLM_API_KEY` / `LLM_MODEL`.
5. Health check path: `/api/health`.

---

## What Breaks First at 100,000 Fans?

In order of what hits its ceiling first on a single deployment:

1. **WebSocket fan-out on one Node instance (~10k–30k open sockets):** Memory, file descriptors, and per-event JSON writes saturate a single event loop.
   *Fix:* Horizontally scale stateless WS gateway nodes behind a Layer-4/WebSocket-aware load balancer, all subscribed to Redis pub/sub (or Redis Sharded Pub/Sub / NATS JetStream), and pre-serialize every broadcast frame once per room.
2. **PostgreSQL read storms during reconnect spikes (e.g., after a wicket or brief network blip):** 100k phones calling `SELECT * FROM balls WHERE seq > X` simultaneously overwhelms connection pools and CPU.
   *Fix:* Add PgBouncer, read replicas, and a **Redis hot ring-buffer** (latest ~200 balls / current innings) so 99% of reconnect replays never hit Postgres, plus client-side jittered exponential backoff.
3. **LLM rate limits & tail latency:** Generating commentary or answering "Ask" per user request hits provider quotas fast.
   *Fix:* Commentary is generated **once per ball** (not per viewer) and cached on the ball/Redis. Deduplicate/cache popular "Ask" intents for a few seconds and keep template/rule fallbacks always ready.
4. **Chat broadcast amplification:** 100k viewers reading every single message creates an $O(N^2)$ write storm if everyone posts.
   *Fix:* Shard chat into regional/match rooms, batch/coalesce outgoing chat frames (e.g., flush every 250ms), and drop slow consumers (`ws.bufferedAmount` backpressure).
5. **Simulator & prediction write contention:** Only one simulator writes every 2.5s (tiny load), and prediction writes peak right before an over locks (`FOR UPDATE` on the `matches` row).
   *Fix:* Move the over-open window check to an atomic Redis Lua script / cached epoch key before touching Postgres so hot lock contention stays off the single match row.
