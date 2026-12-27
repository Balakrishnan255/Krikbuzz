import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireAdmin } from '../middleware/auth.js';
import { mapBallRow, mapMatchRow, stepMatch } from '../cricket/simulator.js';
import { computeInningsScorecard } from '../cricket/scorecard.js';

const router = Router();

router.get('/', async (_req, res, next) => {
  try {
    const { rows } = await query('SELECT * FROM matches ORDER BY id ASC');
    res.json({ matches: rows.map(mapMatchRow) });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/balls', async (req, res, next) => {
  try {
    const matchId = req.params.id;
    const matchRes = await query(
      'SELECT id, game_no, innings FROM matches WHERE id = $1',
      [matchId]
    );
    if (!matchRes.rows[0]) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const sinceParam = req.query.since;
    if (sinceParam !== undefined && sinceParam !== '') {
      const since = Number(sinceParam);
      if (!Number.isInteger(since) || since < 0) {
        return res.status(400).json({ error: 'since must be a non-negative integer' });
      }
      // Always return EVERY ball after seq across all games/innings.
      const { rows } = await query(
        `SELECT * FROM balls
         WHERE match_id = $1 AND seq > $2
         ORDER BY seq ASC`,
        [matchId, since]
      );
      return res.json({ balls: rows.map(mapBallRow) });
    }

    // First-time visitor: return only the current innings of the current game.
    const { game_no: gameNo, innings } = matchRes.rows[0];
    const { rows } = await query(
      `SELECT * FROM balls
       WHERE match_id = $1 AND game_no = $2 AND innings = $3
       ORDER BY seq ASC`,
      [matchId, gameNo, innings]
    );
    return res.json({ balls: rows.map(mapBallRow) });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/scorecard', async (req, res, next) => {
  try {
    const matchId = req.params.id;
    const matchRes = await query('SELECT * FROM matches WHERE id = $1', [matchId]);
    const matchRow = matchRes.rows[0];
    if (!matchRow) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const match = mapMatchRow(matchRow);
    const gameNo = req.query.game ? Number(req.query.game) : match.gameNo;
    if (!Number.isInteger(gameNo) || gameNo < 1) {
      return res.status(400).json({ error: 'game must be a positive integer' });
    }

    const { rows } = await query(
      `SELECT * FROM balls
       WHERE match_id = $1 AND game_no = $2
       ORDER BY seq ASC`,
      [matchId, gameNo]
    );

    const inn1Balls = rows.filter((b) => b.innings === 1);
    const inn2Balls = rows.filter((b) => b.innings === 2);

    const innings = [];
    if (inn1Balls.length > 0 || (gameNo === match.gameNo && match.innings === 1)) {
      innings.push(
        computeInningsScorecard(inn1Balls, {
          innings: 1,
          battingTeam: inn1Balls[0]?.batting_team || match.teamA,
          bowlingTeam: inn1Balls[0]?.bowling_team || match.teamB,
          strikerName: match.strikerName,
          nonStrikerName: match.nonStrikerName,
          isCurrentInnings: gameNo === match.gameNo && match.innings === 1,
        })
      );
    }

    if (inn2Balls.length > 0 || (gameNo === match.gameNo && match.innings === 2)) {
      innings.push(
        computeInningsScorecard(inn2Balls, {
          innings: 2,
          battingTeam: inn2Balls[0]?.batting_team || match.teamB,
          bowlingTeam: inn2Balls[0]?.bowling_team || match.teamA,
          strikerName: match.strikerName,
          nonStrikerName: match.nonStrikerName,
          isCurrentInnings: gameNo === match.gameNo && match.innings === 2,
        })
      );
    }

    return res.json({
      matchId,
      gameNo,
      status: match.status,
      target: match.target,
      innings,
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/simulate', requireAdmin, async (req, res, next) => {
  try {
    const result = await stepMatch(req.params.id);
    if (!result) {
      return res.status(404).json({ error: 'Match not found' });
    }
    return res.json({ ball: result.ball, match: result.match });
  } catch (err) {
    return next(err);
  }
});

export default router;
