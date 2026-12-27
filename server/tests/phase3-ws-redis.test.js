import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { config } from '../src/config.js';
import { pool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDatabase } from '../src/db/seed.js';
import { createApp } from '../src/app.js';
import { onBallRecorded, stepMatch } from '../src/cricket/simulator.js';
import { createMemoryPubSub, matchChannel } from '../src/realtime/pubsub.js';
import { attachWebSocketServer } from '../src/realtime/ws.js';

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    ws.on('message', (data) => {
      messages.push({ data: JSON.parse(data.toString()), at: Date.now() });
    });
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
  });
}

async function waitForCount(messages, count, timeoutMs = 2000) {
  const start = Date.now();
  while (messages.length < count) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for ${count} messages (got ${messages.length})`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('Phase 3: WebSocket & Pub/Sub', () => {
  let sharedEmitter;
  let busA;
  let busB;
  let serverA;
  let serverB;
  let wsA;
  let wsB;
  let portA;
  let portB;
  let offBall;

  before(async () => {
    await runMigrations();
    await seedDatabase();
    await pool.query('DELETE FROM balls');
    await pool.query(
      `UPDATE matches
       SET status='live', game_no=1, innings=1, overs_per_innings=2,
           batting_team=team_a, bowling_team=team_b, target=NULL,
           runs=0, wickets=0, legal_balls=0, current_over=1, delivery_in_over=0,
           striker_idx=0, non_striker_idx=1, next_batter_idx=2, bowler_idx=0, last_seq=0
       WHERE id='demo'`
    );

    sharedEmitter = new EventEmitter();
    busA = createMemoryPubSub(sharedEmitter);
    busB = createMemoryPubSub(sharedEmitter);

    serverA = http.createServer(createApp());
    serverB = http.createServer(createApp());
    wsA = attachWebSocketServer(serverA, busA);
    wsB = attachWebSocketServer(serverB, busB);

    // Instance A publishes simulated balls to the shared pub/sub bus (just like Redis).
    offBall = onBallRecorded(async ({ ball }) => {
      await busA.publish(matchChannel(ball.matchId), ball);
    });

    await new Promise((r) => serverA.listen(0, r));
    await new Promise((r) => serverB.listen(0, r));
    portA = serverA.address().port;
    portB = serverB.address().port;
  });

  after(async () => {
    offBall?.();
    await wsA.close();
    await wsB.close();
    await new Promise((r) => serverA.close(r));
    await new Promise((r) => serverB.close(r));
    await pool.query('DELETE FROM balls');
    await pool.query('UPDATE matches SET overs_per_innings=$1 WHERE id=$2', [
      config.simulatorOversPerInnings,
      'demo',
    ]);
    await pool.end();
  });

  it('replays missed balls in order before live ones with no gaps or duplicates across instances', async () => {
    const seeded = [];
    for (let i = 0; i < 4; i += 1) {
      const res = await stepMatch('demo', { outcome: { runsOffBat: 1 } });
      seeded.push(res.ball.seq);
    }

    // Client disconnects after ball 1 and reconnects to INSTANCE B with ?since=seeded[0]
    const client = await openWs(
      `ws://127.0.0.1:${portB}/ws?matchId=demo&since=${seeded[0]}`
    );

    await waitForCount(client.messages, 3); // seeded[1], seeded[2], seeded[3]

    // Now publish 2 live balls from INSTANCE A (plus duplicate of seeded[3] to verify dedupe)
    await busA.publish(matchChannel('demo'), { type: 'ball', seq: seeded[3] });
    const live1 = await stepMatch('demo', { outcome: { runsOffBat: 4 } });
    const live2 = await stepMatch('demo', { outcome: { runsOffBat: 2 } });

    await waitForCount(client.messages, 5);
    const receivedSeqs = client.messages.map((m) => m.data.seq);

    assert.deepEqual(receivedSeqs, [
      seeded[1],
      seeded[2],
      seeded[3],
      live1.ball.seq,
      live2.ball.seq,
    ]);
    assert.ok(client.messages.every((m) => m.data.type === 'ball'));
    client.ws.close();
  });

  it('delivers every live ball to 50 concurrent WebSocket clients within 1 second', async () => {
    const latestSeqRes = await pool.query('SELECT COALESCE(MAX(seq), 0) AS s FROM balls');
    const latestSeq = Number(latestSeqRes.rows[0].s);

    const clients = await Promise.all(
      Array.from({ length: 50 }, () =>
        openWs(`ws://127.0.0.1:${portB}/ws?matchId=demo&since=${latestSeq}`)
      )
    );

    // Give connections a brief moment to complete replay phase.
    await new Promise((r) => setTimeout(r, 80));

    const startTime = Date.now();
    const { ball } = await stepMatch('demo', { outcome: { runsOffBat: 6 } });

    await Promise.all(clients.map((c) => waitForCount(c.messages, 1, 1000)));
    const maxLatencyMs = Math.max(
      ...clients.map((c) => c.messages[0].at - startTime)
    );

    for (const c of clients) {
      assert.equal(c.messages[0].data.type, 'ball');
      assert.equal(c.messages[0].data.seq, ball.seq);
      c.ws.close();
    }

    assert.ok(maxLatencyMs < 1000, `expected < 1000ms delivery, got ${maxLatencyMs}ms`);
  });

  it('first-time WS connection without since receives only current innings', async () => {
    // Push match into innings 2 (overs_per_innings is 2 => 12 legal balls ends innings 1)
    for (let i = 0; i < 8; i += 1) {
      await stepMatch('demo', { outcome: { runsOffBat: 1 } });
    }
    const check = await pool.query("SELECT game_no, innings FROM matches WHERE id = 'demo'");
    assert.equal(check.rows[0].innings, 2);

    const client = await openWs(`ws://127.0.0.1:${portA}/ws?matchId=demo`);
    await waitForCount(client.messages, 1);

    // Give replay a moment to finish
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(client.messages.length >= 1);
    assert.ok(client.messages.every((m) => m.data.innings === 2));
    client.ws.close();
  });
});
