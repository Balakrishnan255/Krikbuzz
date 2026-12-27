import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireAdmin } from '../middleware/auth.js';
import { mapBallRow, mapMatchRow, stepMatch } from '../cricket/simulator.js';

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
