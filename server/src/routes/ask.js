import { Router } from 'express';
import { z } from 'zod';
import { answerMatchQuestion } from '../ai/ask.js';
import { getLatestInningsSummary } from '../ai/summary.js';

const router = Router();

const askSchema = z.object({
  question: z.string().trim().min(1).max(300),
});

router.post('/:id/ask', async (req, res, next) => {
  try {
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'A question (1-300 chars) is required' });
    }

    const result = await answerMatchQuestion(req.params.id, parsed.data.question);
    if (!result) {
      return res.status(404).json({ error: 'Match not found' });
    }
    return res.json({
      answer: result.answer,
      intent: result.intent,
      source: result.source,
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/summary', async (req, res, next) => {
  try {
    const summary = await getLatestInningsSummary(req.params.id);
    return res.json({ summary });
  } catch (err) {
    return next(err);
  }
});

export default router;
