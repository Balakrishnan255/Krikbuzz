import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { BUCKETS, getLeaderboard, placePrediction } from '../cricket/predictions.js';
import { query } from '../db/pool.js';

const router = Router();

const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1),
  bucket: z.enum(BUCKETS),
});

router.post('/:id/predictions', requireAuth, async (req, res, next) => {
  try {
    const parsed = predictionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid prediction. Provide innings (1|2), over (>=1), and bucket ("0-5", "6-10", or "11+").',
      });
    }

    const result = await placePrediction({
      matchId: req.params.id,
      userId: req.user.id,
      innings: parsed.data.innings,
      over: parsed.data.over,
      bucket: parsed.data.bucket,
    });

    if (result.error) {
      return res.status(result.status).json({
        error: result.error,
        ...(result.allowed ? { allowed: result.allowed } : {}),
      });
    }

    return res.status(201).json({ prediction: result.prediction });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/leaderboard', async (req, res, next) => {
  try {
    const { rows } = await query('SELECT id FROM matches WHERE id = $1', [req.params.id]);
    if (!rows[0]) {
      return res.status(404).json({ error: 'Match not found' });
    }
    const leaderboard = await getLeaderboard(req.params.id);
    return res.json({ leaderboard });
  } catch (err) {
    return next(err);
  }
});

export default router;
