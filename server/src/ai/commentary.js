import { query } from '../db/pool.js';
import { generateText, isLlmConfigured } from './client.js';

/**
 * Generates a single crisp commentary line using ONLY that ball's data.
 * Never blocks the live ball feed; keeps template commentary if LLM is off or fails.
 */
export async function enrichBallCommentary(ball, onUpdated) {
  if (!isLlmConfigured()) return null;

  const ballFacts = {
    overs: ball.score.overs,
    bowler: ball.bowlerName,
    batter: ball.batterName,
    runsOffBat: ball.runsOffBat,
    extraType: ball.extraType,
    extraRuns: ball.extraRuns,
    totalRuns: ball.totalRuns,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    score: `${ball.score.runs}/${ball.score.wickets}`,
  };

  const text = await generateText({
    system:
      'You are a cricket commentator. Write exactly ONE vivid sentence (max 22 words) describing ONLY the ball provided. Do not invent prior balls, match history, or extra stats.',
    prompt: JSON.stringify(ballFacts),
    maxTokens: 60,
    temperature: 0.5,
  });

  if (!text) return null;
  const oneLine = text.replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').slice(0, 220);

  await query('UPDATE balls SET commentary = $2 WHERE seq = $1', [ball.seq, oneLine]);
  if (onUpdated) {
    await onUpdated({ type: 'commentary', matchId: ball.matchId, seq: ball.seq, commentary: oneLine });
  }
  return oneLine;
}
