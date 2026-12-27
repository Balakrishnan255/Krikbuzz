-- Monotonic global ball sequence (never resets across game loops)
CREATE SEQUENCE IF NOT EXISTS ball_seq START 1;

CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS matches (
  id                TEXT PRIMARY KEY,
  title             TEXT NOT NULL,
  team_a            TEXT NOT NULL,
  team_b            TEXT NOT NULL,
  overs_per_innings INTEGER NOT NULL DEFAULT 5,
  status            TEXT NOT NULL DEFAULT 'live'
                    CHECK (status IN ('live', 'innings_break', 'completed')),
  game_no           INTEGER NOT NULL DEFAULT 1,
  innings           INTEGER NOT NULL DEFAULT 1 CHECK (innings IN (1, 2)),
  batting_team      TEXT NOT NULL,
  bowling_team      TEXT NOT NULL,
  target            INTEGER,
  runs              INTEGER NOT NULL DEFAULT 0,
  wickets           INTEGER NOT NULL DEFAULT 0,
  legal_balls       INTEGER NOT NULL DEFAULT 0,
  current_over      INTEGER NOT NULL DEFAULT 1,
  delivery_in_over  INTEGER NOT NULL DEFAULT 0,
  striker_idx       INTEGER NOT NULL DEFAULT 0,
  non_striker_idx   INTEGER NOT NULL DEFAULT 1,
  next_batter_idx   INTEGER NOT NULL DEFAULT 2,
  bowler_idx        INTEGER NOT NULL DEFAULT 0,
  last_seq          BIGINT NOT NULL DEFAULT 0,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS balls (
  seq              BIGINT PRIMARY KEY DEFAULT nextval('ball_seq'),
  match_id         TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  game_no          INTEGER NOT NULL,
  innings          INTEGER NOT NULL CHECK (innings IN (1, 2)),
  over_no          INTEGER NOT NULL CHECK (over_no >= 1),
  delivery_index   INTEGER NOT NULL CHECK (delivery_index >= 1),
  legal_ball_no    INTEGER,
  batting_team     TEXT NOT NULL,
  bowling_team     TEXT NOT NULL,
  batter_name      TEXT NOT NULL,
  bowler_name      TEXT NOT NULL,
  runs_off_bat     INTEGER NOT NULL DEFAULT 0,
  extra_type       TEXT CHECK (extra_type IN ('wide', 'no_ball')),
  extra_runs       INTEGER NOT NULL DEFAULT 0,
  total_runs       INTEGER NOT NULL DEFAULT 0,
  is_legal         BOOLEAN NOT NULL DEFAULT TRUE,
  is_wicket        BOOLEAN NOT NULL DEFAULT FALSE,
  wicket_type      TEXT,
  commentary       TEXT NOT NULL DEFAULT '',
  score_runs       INTEGER NOT NULL,
  score_wickets    INTEGER NOT NULL,
  score_legal_balls INTEGER NOT NULL,
  score_run_rate   NUMERIC(6, 2) NOT NULL,
  score_target     INTEGER,
  striker_name     TEXT NOT NULL,
  non_striker_name TEXT NOT NULL,
  event_type       TEXT NOT NULL DEFAULT 'ball'
                   CHECK (event_type IN ('ball', 'innings_end', 'match_end')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (match_id, game_no, innings, over_no, delivery_index)
);

CREATE INDEX IF NOT EXISTS idx_balls_match_seq
  ON balls (match_id, seq);

CREATE INDEX IF NOT EXISTS idx_balls_current_innings
  ON balls (match_id, game_no, innings, seq);

CREATE TABLE IF NOT EXISTS predictions (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id    TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  game_no     INTEGER NOT NULL,
  innings     INTEGER NOT NULL CHECK (innings IN (1, 2)),
  over_no     INTEGER NOT NULL CHECK (over_no >= 1),
  bucket      TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  actual_runs INTEGER,
  points      INTEGER,
  scored_at   TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, match_id, game_no, innings, over_no)
);

CREATE INDEX IF NOT EXISTS idx_predictions_lookup
  ON predictions (match_id, game_no, innings, over_no);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         BIGSERIAL PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_name  TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_match_time
  ON chat_messages (match_id, created_at DESC);

CREATE TABLE IF NOT EXISTS innings_summaries (
  id           BIGSERIAL PRIMARY KEY,
  match_id     TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  game_no      INTEGER NOT NULL,
  innings      INTEGER NOT NULL CHECK (innings IN (1, 2)),
  batting_team TEXT NOT NULL,
  runs         INTEGER NOT NULL,
  wickets      INTEGER NOT NULL,
  overs        TEXT NOT NULL,
  facts        JSONB NOT NULL,
  highlights   JSONB NOT NULL,
  source       TEXT NOT NULL DEFAULT 'template' CHECK (source IN ('ai', 'template')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (match_id, game_no, innings)
);
