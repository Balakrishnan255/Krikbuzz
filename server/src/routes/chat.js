import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { moderateMessage } from '../ai/moderation.js';
import { matchChannel } from '../realtime/pubsub.js';

const chatSchema = z.object({
  text: z.string().trim().min(1).max(280),
});

export function createChatRouter({ rateLimiter, getPubSub }) {
  const router = Router();

  router.get('/:id/chat', async (req, res, next) => {
    try {
      const { rows } = await query(
        `SELECT id, match_id, user_id, user_name, text, created_at
         FROM chat_messages
         WHERE match_id = $1
         ORDER BY created_at DESC
         LIMIT 50`,
        [req.params.id]
      );
      const messages = rows.reverse().map((r) => ({
        id: Number(r.id),
        matchId: r.match_id,
        userId: Number(r.user_id),
        userName: r.user_name,
        text: r.text,
        createdAt: r.created_at,
      }));
      return res.json({ messages });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/:id/chat', requireAuth, async (req, res, next) => {
    try {
      const matchId = req.params.id;
      const parsed = chatSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Message text (1-280 chars) is required' });
      }

      const matchCheck = await query('SELECT id FROM matches WHERE id = $1', [matchId]);
      if (!matchCheck.rows[0]) {
        return res.status(404).json({ error: 'Match not found' });
      }

      // 5 messages per 10 s per user -> 429
      const limit = await rateLimiter(`chat:${req.user.id}`);
      if (!limit.allowed) {
        res.set('Retry-After', String(Math.ceil((limit.retryAfterMs || 10_000) / 1000)));
        return res.status(429).json({
          error: 'Rate limit exceeded: max 5 messages every 10 seconds',
        });
      }

      // AI moderation with word-list fallback -> 422
      const mod = await moderateMessage(parsed.data.text);
      if (!mod.allowed) {
        return res.status(422).json({
          error: 'Message blocked by moderation',
          reason: mod.reason,
        });
      }

      const { rows } = await query(
        `INSERT INTO chat_messages (match_id, user_id, user_name, text)
         VALUES ($1, $2, $3, $4)
         RETURNING id, match_id, user_id, user_name, text, created_at`,
        [matchId, req.user.id, req.user.name, parsed.data.text]
      );

      const r = rows[0];
      const message = {
        id: Number(r.id),
        matchId: r.match_id,
        userId: Number(r.user_id),
        userName: r.user_name,
        text: r.text,
        createdAt: r.created_at,
      };

      const pubsub = getPubSub?.();
      if (pubsub) {
        await pubsub.publish(matchChannel(matchId), { type: 'chat', matchId, message });
      }

      return res.status(201).json({ message });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
