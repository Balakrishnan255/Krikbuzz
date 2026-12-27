import { pool, query } from '../db/pool.js';

export const BUCKETS = ['0-5', '6-10', '11+'];

export function bucketForRuns(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scorePredictionBucket(predictedBucket, actualRuns) {
  const actualBucket = bucketForRuns(actualRuns);
  const pIdx = BUCKETS.indexOf(predictedBucket);
  const aIdx = BUCKETS.indexOf(actualBucket);
  if (pIdx === -1 || aIdx === -1) return 0;
  const diff = Math.abs(pIdx - aIdx);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

/**
 * Determines which (gameNo, innings, over) can currently accept predictions.
 * Must be called with the matches row already locked via SELECT ... FOR UPDATE.
 */
export function getNextPredictableOver(matchRow) {
  if (matchRow.status === 'completed') {
    return null;
  }
  if (matchRow.status === 'innings_break') {
    return { gameNo: matchRow.game_no, innings: 2, over: 1 };
  }
  // status === 'live'
  if (matchRow.delivery_in_over === 0) {
    // Ball 1 of current_over has not been bowled yet — still open!
    return {
      gameNo: matchRow.game_no,
      innings: matchRow.innings,
      over: matchRow.current_over,
    };
  }
  // Current over has started — only the NEXT over is allowed.
  const nextOver = matchRow.current_over + 1;
  if (nextOver > matchRow.overs_per_innings) {
    if (matchRow.innings === 1) {
      return { gameNo: matchRow.game_no, innings: 2, over: 1 };
    }
    return null;
  }
  return {
    gameNo: matchRow.game_no,
    innings: matchRow.innings,
    over: nextOver,
  };
}

/**
 * Race-safe prediction placement.
 * Locks the matches row FOR UPDATE so it strictly serializes with simulator ball writes.
 */
export async function placePrediction({ matchId, userId, innings, over, bucket }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: matchRows } = await client.query(
      'SELECT * FROM matches WHERE id = $1 FOR UPDATE',
      [matchId]
    );
    const match = matchRows[0];
    if (!match) {
      await client.query('ROLLBACK');
      return { status: 404, error: 'Match not found' };
    }

    const allowed = getNextPredictableOver(match);
    if (!allowed) {
      await client.query('ROLLBACK');
      return { status: 409, error: 'No upcoming over available for predictions right now' };
    }

    if (innings !== allowed.innings || over !== allowed.over) {
      await client.query('ROLLBACK');
      return {
        status: 409,
        error: `Predictions are only open for innings ${allowed.innings}, over ${allowed.over}`,
        allowed,
      };
    }

    const { rows } = await client.query(
      `INSERT INTO predictions (user_id, match_id, game_no, innings, over_no, bucket)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, user_id, match_id, game_no, innings, over_no, bucket, created_at`,
      [userId, matchId, allowed.gameNo, innings, over, bucket]
    );

    await client.query('COMMIT');
    const row = rows[0];
    return {
      status: 201,
      prediction: {
        id: Number(row.id),
        userId: Number(row.user_id),
        matchId: row.match_id,
        gameNo: row.game_no,
        innings: row.innings,
        over: row.over_no,
        bucket: row.bucket,
        createdAt: row.created_at,
      },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      return { status: 409, error: 'You already submitted a prediction for this over' };
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function scoreOverPredictions({ matchId, gameNo, innings, overNo }) {
  const { rows: sumRows } = await query(
    `SELECT COALESCE(SUM(total_runs), 0)::int AS actual_runs
     FROM balls
     WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over_no = $4`,
    [matchId, gameNo, innings, overNo]
  );
  const actualRuns = sumRows[0]?.actual_runs ?? 0;

  const { rows: pending } = await query(
    `SELECT id, bucket
     FROM predictions
     WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over_no = $4
       AND scored_at IS NULL`,
    [matchId, gameNo, innings, overNo]
  );

  if (pending.length === 0) return { scoredCount: 0, actualRuns };

  for (const pred of pending) {
    const points = scorePredictionBucket(pred.bucket, actualRuns);
    await query(
      `UPDATE predictions
       SET actual_runs = $2, points = $3, scored_at = NOW()
       WHERE id = $1`,
      [pred.id, actualRuns, points]
    );
  }

  return { scoredCount: pending.length, actualRuns };
}

export async function getLeaderboard(matchId, limit = 50) {
  const { rows } = await query(
    `SELECT u.id AS user_id,
            u.name,
            COALESCE(SUM(p.points), 0)::int AS points,
            COUNT(p.id)::int AS predictions,
            COUNT(*) FILTER (WHERE p.points = 10)::int AS exact_hits,
            COUNT(*) FILTER (WHERE p.points = 3)::int AS close_hits
     FROM predictions p
     JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1 AND p.scored_at IS NOT NULL
     GROUP BY u.id, u.name
     ORDER BY points DESC, exact_hits DESC, u.name ASC
     LIMIT $2`,
    [matchId, limit]
  );

  return rows.map((r) => ({
    userId: Number(r.user_id),
    name: r.name,
    points: r.points,
    predictions: r.predictions,
    exactHits: r.exact_hits,
    closeHits: r.close_hits,
  }));
}
