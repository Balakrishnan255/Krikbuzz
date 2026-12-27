import http from 'node:http';
import { config } from './config.js';
import { createApp } from './app.js';
import { pool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { seedDatabase } from './db/seed.js';
import { onBallRecorded, startSimulatorLoop } from './cricket/simulator.js';
import { getLeaderboard, scoreOverPredictions } from './cricket/predictions.js';
import { enrichBallCommentary } from './ai/commentary.js';
import { generateInningsSummary } from './ai/summary.js';
import { createMemoryPubSub, createRedisPubSub, matchChannel } from './realtime/pubsub.js';
import { attachWebSocketServer } from './realtime/ws.js';

async function initPubSub() {
  try {
    const bus = await createRedisPubSub(config.redisUrl);
    console.log(`Pub/Sub connected to Redis (${config.redisUrl}).`);
    return bus;
  } catch (err) {
    console.warn(`Redis unavailable (${err.message}); falling back to in-memory pub/sub.`);
    return createMemoryPubSub();
  }
}

async function start() {
  await runMigrations();
  await seedDatabase();

  const pubsub = await initPubSub();
  const app = createApp({ pubsub });
  const server = http.createServer(app);
  const wsServer = attachWebSocketServer(server, pubsub);

  const offBall = onBallRecorded(async ({ ball, overCompleted, inningsEnded }) => {
    // 1. Broadcast ball immediately with template commentary (AI never blocks the feed).
    await pubsub.publish(matchChannel(ball.matchId), ball);

    // 2. Async AI commentary enrichment for this ball only.
    setImmediate(() => {
      enrichBallCommentary(ball, (update) =>
        pubsub.publish(matchChannel(ball.matchId), update)
      ).catch((err) => console.error('Commentary AI error:', err.message));
    });

    // 3. Score predictions once an over finishes (or innings ends early) and push leaderboard.
    if (overCompleted || inningsEnded) {
      const scored = await scoreOverPredictions({
        matchId: ball.matchId,
        gameNo: ball.gameNo,
        innings: ball.innings,
        overNo: ball.overNo,
      });
      if (scored.scoredCount > 0) {
        const leaderboard = await getLeaderboard(ball.matchId);
        await pubsub.publish(matchChannel(ball.matchId), {
          type: 'leaderboard',
          matchId: ball.matchId,
          leaderboard,
        });
      }
    }

    // 4. Generate 3-highlight AI innings summary from computed DB facts.
    if (inningsEnded) {
      setImmediate(() => {
        generateInningsSummary({
          matchId: ball.matchId,
          gameNo: ball.gameNo,
          innings: ball.innings,
          target: ball.score.target,
        })
          .then((summary) => {
            if (summary) {
              return pubsub.publish(matchChannel(ball.matchId), {
                type: 'summary',
                matchId: ball.matchId,
                summary,
              });
            }
          })
          .catch((err) => console.error('Innings summary error:', err.message));
      });
    }
  });

  const stopSimulator = config.simulatorEnabled
    ? startSimulatorLoop({ matchId: 'demo', intervalMs: config.simulatorIntervalMs })
    : async () => {};

  server.listen(config.port, '0.0.0.0', () => {
    console.log(`Krikbuzz server listening on http://0.0.0.0:${config.port}`);
  });

  const shutdown = async () => {
    offBall();
    await stopSimulator();
    await wsServer.close();
    await pubsub.close();
    server.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
