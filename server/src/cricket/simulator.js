import { pool } from '../db/pool.js';
import { config } from '../config.js';
import { getTeamRoster } from './teams.js';
import {
  applyBall,
  formatOvers,
  calcRunRate,
  generateDeliveryOutcome,
  prepareNextPhase,
} from './scoring.js';

// Fixed 64-bit key for PostgreSQL advisory lock so only one simulator runs across all instances.
const SIMULATOR_LOCK_KEY = 928374651;

const listeners = new Set();

export function onBallRecorded(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function mapMatchRow(row) {
  const battingRoster = getTeamRoster(row.batting_team);
  const bowlingRoster = getTeamRoster(row.bowling_team);
  return {
    id: row.id,
    title: row.title,
    teamA: row.team_a,
    teamB: row.team_b,
    oversPerInnings: row.overs_per_innings,
    status: row.status,
    gameNo: row.game_no,
    innings: row.innings,
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    target: row.target,
    runs: row.runs,
    wickets: row.wickets,
    legalBalls: row.legal_balls,
    overs: formatOvers(row.legal_balls),
    runRate: calcRunRate(row.runs, row.legal_balls),
    currentOver: row.current_over,
    deliveryInOver: row.delivery_in_over,
    strikerName: battingRoster.batters[row.striker_idx] || 'Batter',
    nonStrikerName: battingRoster.batters[row.non_striker_idx] || 'Batter',
    bowlerName: bowlingRoster.bowlers[row.bowler_idx % bowlingRoster.bowlers.length],
    lastSeq: Number(row.last_seq),
    updatedAt: row.updated_at,
  };
}

export function mapBallRow(row) {
  return {
    type: 'ball',
    seq: Number(row.seq),
    matchId: row.match_id,
    gameNo: row.game_no,
    innings: row.innings,
    over: row.over_no,
    overNo: row.over_no,
    deliveryIndex: row.delivery_index,
    legalBallNo: row.legal_ball_no,
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    batterName: row.batter_name,
    bowlerName: row.bowler_name,
    runsOffBat: row.runs_off_bat,
    extraType: row.extra_type,
    extraRuns: row.extra_runs,
    totalRuns: row.total_runs,
    isLegal: row.is_legal,
    isWicket: row.is_wicket,
    wicketType: row.wicket_type,
    commentary: row.commentary,
    score: {
      runs: row.score_runs,
      wickets: row.score_wickets,
      legalBalls: row.score_legal_balls,
      overs: formatOvers(row.score_legal_balls),
      runRate: Number(row.score_run_rate),
      target: row.score_target,
    },
    strikerName: row.striker_name,
    nonStrikerName: row.non_striker_name,
    eventType: row.event_type,
    createdAt: row.created_at,
  };
}

function rowToState(row) {
  return {
    id: row.id,
    teamA: row.team_a,
    teamB: row.team_b,
    oversPerInnings: row.overs_per_innings,
    status: row.status,
    gameNo: row.game_no,
    innings: row.innings,
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    target: row.target,
    runs: row.runs,
    wickets: row.wickets,
    legalBalls: row.legal_balls,
    currentOver: row.current_over,
    deliveryInOver: row.delivery_in_over,
    strikerIdx: row.striker_idx,
    nonStrikerIdx: row.non_striker_idx,
    nextBatterIdx: row.next_batter_idx,
    bowlerIdx: row.bowler_idx,
  };
}

/**
 * Atomically simulates one delivery for a match inside a transaction with row lock.
 * Safe to call from both the background simulator and POST /api/matches/:id/simulate.
 */
export async function stepMatch(matchId, { outcome } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query(
      'SELECT * FROM matches WHERE id = $1 FOR UPDATE',
      [matchId]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }

    const baseState = prepareNextPhase(rowToState(rows[0]));
    const delivery = outcome || generateDeliveryOutcome();
    const { ball, nextState } = applyBall(baseState, delivery);

    const inserted = await client.query(
      `INSERT INTO balls (
         match_id, game_no, innings, over_no, delivery_index, legal_ball_no,
         batting_team, bowling_team, batter_name, bowler_name,
         runs_off_bat, extra_type, extra_runs, total_runs,
         is_legal, is_wicket, wicket_type, commentary,
         score_runs, score_wickets, score_legal_balls, score_run_rate, score_target,
         striker_name, non_striker_name, event_type
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10,
         $11, $12, $13, $14,
         $15, $16, $17, $18,
         $19, $20, $21, $22, $23,
         $24, $25, $26
       )
       RETURNING *`,
      [
        ball.matchId,
        ball.gameNo,
        ball.innings,
        ball.overNo,
        ball.deliveryIndex,
        ball.legalBallNo,
        ball.battingTeam,
        ball.bowlingTeam,
        ball.batterName,
        ball.bowlerName,
        ball.runsOffBat,
        ball.extraType,
        ball.extraRuns,
        ball.totalRuns,
        ball.isLegal,
        ball.isWicket,
        ball.wicketType,
        ball.commentary,
        ball.scoreRuns,
        ball.scoreWickets,
        ball.scoreLegalBalls,
        ball.scoreRunRate,
        ball.scoreTarget,
        ball.strikerName,
        ball.nonStrikerName,
        ball.eventType,
      ]
    );

    const seq = Number(inserted.rows[0].seq);

    const updatedMatch = await client.query(
      `UPDATE matches
       SET status = $2,
           game_no = $3,
           innings = $4,
           batting_team = $5,
           bowling_team = $6,
           target = $7,
           runs = $8,
           wickets = $9,
           legal_balls = $10,
           current_over = $11,
           delivery_in_over = $12,
           striker_idx = $13,
           non_striker_idx = $14,
           next_batter_idx = $15,
           bowler_idx = $16,
           last_seq = $17,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        matchId,
        nextState.status,
        nextState.gameNo,
        nextState.innings,
        nextState.battingTeam,
        nextState.bowlingTeam,
        nextState.target,
        nextState.runs,
        nextState.wickets,
        nextState.legalBalls,
        nextState.currentOver,
        nextState.deliveryInOver,
        nextState.strikerIdx,
        nextState.nonStrikerIdx,
        nextState.nextBatterIdx,
        nextState.bowlerIdx,
        seq,
      ]
    );

    await client.query('COMMIT');

    const payload = {
      ball: mapBallRow(inserted.rows[0]),
      match: mapMatchRow(updatedMatch.rows[0]),
      overCompleted: ball.overCompleted,
      inningsEnded: ball.eventType === 'innings_end' || ball.eventType === 'match_end',
    };

    for (const listener of listeners) {
      Promise.resolve(listener(payload)).catch((err) => {
        console.error('Ball listener error:', err);
      });
    }

    return payload;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Tries to acquire a session-level PostgreSQL advisory lock on a dedicated client.
 * Only one server instance in a fleet becomes the active simulator leader.
 */
export async function tryAcquireSimulatorLock(lockKey = SIMULATOR_LOCK_KEY) {
  const client = await pool.connect();
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [
      lockKey,
    ]);
    if (rows[0]?.locked) {
      return {
        acquired: true,
        async release() {
          try {
            await client.query('SELECT pg_advisory_unlock($1)', [lockKey]);
          } finally {
            client.release();
          }
        },
      };
    }
    client.release();
    return { acquired: false, async release() {} };
  } catch (err) {
    client.release();
    throw err;
  }
}

export function startSimulatorLoop({
  matchId = 'demo',
  intervalMs = config.simulatorIntervalMs,
} = {}) {
  let stopped = false;
  let timer = null;
  let lock = null;

  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(async () => {
      try {
        if (!lock?.acquired) {
          lock = await tryAcquireSimulatorLock();
          if (lock.acquired) {
            console.log(`Simulator lock acquired for match "${matchId}" (${intervalMs}ms).`);
          }
        }
        if (lock?.acquired) {
          await stepMatch(matchId);
        }
      } catch (err) {
        console.error('Simulator tick failed:', err.message);
        if (lock?.acquired) {
          await lock.release().catch(() => {});
          lock = null;
        }
      } finally {
        schedule();
      }
    }, intervalMs);
    timer.unref?.();
  };

  schedule();

  return async function stopSimulator() {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (lock?.acquired) {
      await lock.release().catch(() => {});
      lock = null;
    }
  };
}
