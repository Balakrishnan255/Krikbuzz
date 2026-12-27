import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDatabase } from '../src/db/seed.js';
import { createApp } from '../src/app.js';
import { stepMatch } from '../src/cricket/simulator.js';
import {
  bucketForRuns,
  scoreOverPredictions,
  scorePredictionBucket,
} from '../src/cricket/predictions.js';
import { createMemoryPubSub, matchChannel } from '../src/realtime/pubsub.js';
import { generateInningsSummary } from '../src/ai/summary.js';
import { checkWordList } from '../src/ai/moderation.js';
import { config } from '../src/config.js';

describe('Phase 4 & 5: Predictions Unit Tests', () => {
  it('maps runs to buckets and awards 10 / 3 / 0 points', () => {
    assert.equal(bucketForRuns(0), '0-5');
    assert.equal(bucketForRuns(5), '0-5');
    assert.equal(bucketForRuns(6), '6-10');
    assert.equal(bucketForRuns(10), '6-10');
    assert.equal(bucketForRuns(11), '11+');

    assert.equal(scorePredictionBucket('6-10', 8), 10); // exact
    assert.equal(scorePredictionBucket('0-5', 8), 3); // neighboring
    assert.equal(scorePredictionBucket('11+', 8), 3); // neighboring
    assert.equal(scorePredictionBucket('0-5', 14), 0); // opposite
    assert.equal(scorePredictionBucket('11+', 2), 0); // opposite
  });

  it('word-list moderation blocks abuse and permits normal banter', () => {
    assert.equal(checkWordList('What a classic six!').allowed, true);
    assert.equal(checkWordList('Great passion on the field').allowed, true);
    assert.equal(checkWordList('You are an idiot').allowed, false);
  });
});

describe('Phase 4 & 5: Predictions, Chat, Ask & Summary Integration', () => {
  let server;
  let baseUrl;
  let pubsub;
  let fan1Token;
  let fan2Token;
  const receivedChat = [];

  async function req(path, options = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }

  before(async () => {
    await runMigrations();
    await seedDatabase();
    await pool.query('DELETE FROM predictions');
    await pool.query('DELETE FROM chat_messages');
    await pool.query('DELETE FROM innings_summaries');
    await pool.query('DELETE FROM balls');
    await pool.query("DELETE FROM users WHERE role = 'fan'");
    await pool.query(
      `UPDATE matches
       SET status='live', game_no=1, innings=1, overs_per_innings=2,
           batting_team=team_a, bowling_team=team_b, target=NULL,
           runs=0, wickets=0, legal_balls=0, current_over=1, delivery_in_over=0,
           striker_idx=0, non_striker_idx=1, next_batter_idx=2, bowler_idx=0, last_seq=0
       WHERE id='demo'`
    );

    pubsub = createMemoryPubSub();
    await pubsub.subscribe(matchChannel('demo'), (evt) => {
      if (evt.type === 'chat') receivedChat.push(evt.message);
    });

    server = http.createServer(createApp({ pubsub }));
    await new Promise((r) => server.listen(0, r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    const u1 = await req('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email: 'fan1@test.com', password: 'password123', name: 'Fan One' }),
    });
    fan1Token = u1.body.token;

    const u2 = await req('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email: 'fan2@test.com', password: 'password123', name: 'Fan Two' }),
    });
    fan2Token = u2.body.token;
  });

  after(async () => {
    await pool.query('DELETE FROM predictions');
    await pool.query('DELETE FROM chat_messages');
    await pool.query('DELETE FROM innings_summaries');
    await pool.query('DELETE FROM balls');
    await pool.query("DELETE FROM users WHERE role = 'fan'");
    await pool.query('UPDATE matches SET overs_per_innings=$1 WHERE id=$2', [
      config.simulatorOversPerInnings,
      'demo',
    ]);
    await pubsub.close();
    await new Promise((r) => server.close(r));
    await pool.end();
  });

  it('enforces next-over prediction, uniqueness, scoring (10/3), and leaderboard', async () => {
    // Before ball 1 of over 1: over 1 is open; over 2 is NOT allowed yet
    const tooFar = await req('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fan1Token}` },
      body: JSON.stringify({ innings: 1, over: 2, bucket: '6-10' }),
    });
    assert.equal(tooFar.status, 409);

    const p1 = await req('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fan1Token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
    });
    assert.equal(p1.status, 201);

    // Duplicate prediction for same over rejected by DB constraint
    const dup = await req('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fan1Token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '11+' }),
    });
    assert.equal(dup.status, 409);

    // Fan 2 predicts 0-5 (neighboring bucket when actual is 8)
    const p2 = await req('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fan2Token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
    });
    assert.equal(p2.status, 201);

    // Bowl ball 1 of over 1: over 1 locks immediately!
    await stepMatch('demo', { outcome: { runsOffBat: 4 } });

    const lateUser = await req('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email: 'late@test.com', password: 'password123', name: 'Late Fan' }),
    });
    const locked = await req('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${lateUser.body.token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
    });
    assert.equal(locked.status, 409);

    // Finish over 1 with total 8 runs (4 + 1 + 1 + 1 + 1 + 0)
    await stepMatch('demo', { outcome: { runsOffBat: 1 } });
    await stepMatch('demo', { outcome: { runsOffBat: 1 } });
    await stepMatch('demo', { outcome: { runsOffBat: 1 } });
    await stepMatch('demo', { outcome: { runsOffBat: 1 } });
    await stepMatch('demo', { outcome: { runsOffBat: 0 } });

    const scored = await scoreOverPredictions({ matchId: 'demo', gameNo: 1, innings: 1, overNo: 1 });
    assert.equal(scored.actualRuns, 8);
    assert.equal(scored.scoredCount, 2);

    const lb = await req('/api/matches/demo/leaderboard');
    assert.equal(lb.status, 200);
    assert.equal(lb.body.leaderboard[0].name, 'Fan One');
    assert.equal(lb.body.leaderboard[0].points, 10);
    assert.equal(lb.body.leaderboard[1].name, 'Fan Two');
    assert.equal(lb.body.leaderboard[1].points, 3);
  });

  it('prevents race between ball 1 and a prediction on the same over', async () => {
    const racer = await req('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email: 'racer@test.com', password: 'password123', name: 'Racer' }),
    });
    const [ballRes, predRes] = await Promise.all([
      stepMatch('demo', { outcome: { runsOffBat: 0 } }),
      req('/api/matches/demo/predictions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${racer.body.token}` },
        body: JSON.stringify({ innings: 1, over: 2, bucket: '0-5' }),
      }),
    ]);
    assert.ok(ballRes.ball.overNo === 2);
    // Either prediction won the lock first (201) or ball 1 won first (409 locked) — never an error!
    assert.ok(predRes.status === 201 || predRes.status === 409);
  });

  it('chat enforces moderation (422), realtime publish, and 5/10s rate limit (429)', async () => {
    const bad = await req('/api/matches/demo/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fan2Token}` },
      body: JSON.stringify({ text: 'You are an idiot!' }),
    });
    assert.equal(bad.status, 422);

    for (let i = 1; i <= 5; i += 1) {
      const ok = await req('/api/matches/demo/chat', {
        method: 'POST',
        headers: { Authorization: `Bearer ${fan1Token}` },
        body: JSON.stringify({ text: `Great shot #${i}!` }),
      });
      assert.equal(ok.status, 201);
    }

    const sixth = await req('/api/matches/demo/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fan1Token}` },
      body: JSON.stringify({ text: 'Too fast message' }),
    });
    assert.equal(sixth.status, 429);

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(receivedChat.length, 5);
  });

  it('ask computes exact DB numbers for supported intents and refuses unrelated questions', async () => {
    // Finish innings 1 with a wicket and a six
    await stepMatch('demo', { outcome: { runsOffBat: 6 } });
    await stepMatch('demo', { outcome: { runsOffBat: 0, isWicket: true, wicketType: 'bowled' } });
    await stepMatch('demo', { outcome: { runsOffBat: 2 } });
    await stepMatch('demo', { outcome: { runsOffBat: 0 } });
    await stepMatch('demo', { outcome: { runsOffBat: 0 } });

    const scoreRes = await req('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the score?' }),
    });
    assert.equal(scoreRes.status, 200);
    assert.match(scoreRes.body.answer, /16\/1/);

    const rrRes = await req('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the run rate?' }),
    });
    assert.match(rrRes.body.answer, /8/);

    const targetRes = await req('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the target?' }),
    });
    assert.match(targetRes.body.answer, /17/);

    const boundsRes = await req('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'How many fours and sixes?' }),
    });
    assert.match(boundsRes.body.answer, /1 four and 1 six/);

    const wicketsRes = await req('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'How many wickets fell?' }),
    });
    assert.match(wicketsRes.body.answer, /1 wicket/);

    const topRes = await req('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'Who is the top scorer?' }),
    });
    assert.equal(topRes.body.intent, 'top_scorer');

    const econRes = await req('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the bowler economy?' }),
    });
    assert.equal(econRes.body.intent, 'bowler_economy');

    const lastOverRes = await req('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'What happened in the last over?' }),
    });
    assert.equal(lastOverRes.body.intent, 'last_over');

    const refused = await req('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the weather in Tokyo?' }),
    });
    assert.equal(refused.body.intent, 'unsupported');
    assert.match(refused.body.answer, /only answer live match stats/i);
  });

  it('generates and stores a 3-highlight innings summary from computed facts', async () => {
    const summary = await generateInningsSummary({
      matchId: 'demo',
      gameNo: 1,
      innings: 1,
      target: 17,
    });
    assert.equal(summary.runs, 16);
    assert.equal(summary.wickets, 1);
    assert.equal(summary.highlights.length, 3);

    const getRes = await req('/api/matches/demo/summary');
    assert.equal(getRes.status, 200);
    assert.equal(getRes.body.summary.highlights.length, 3);
  });
});
