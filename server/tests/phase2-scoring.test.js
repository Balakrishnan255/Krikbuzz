import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { config } from '../src/config.js';
import { pool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDatabase } from '../src/db/seed.js';
import { createApp } from '../src/app.js';
import {
  applyBall,
  calcRunRate,
  formatOvers,
  prepareNextPhase,
} from '../src/cricket/scoring.js';
import { stepMatch, tryAcquireSimulatorLock } from '../src/cricket/simulator.js';

function makeState(overrides = {}) {
  return {
    id: 'demo',
    teamA: 'Mumbai Meteors',
    teamB: 'Bengaluru Blasters',
    oversPerInnings: 2,
    status: 'live',
    gameNo: 1,
    innings: 1,
    battingTeam: 'Mumbai Meteors',
    bowlingTeam: 'Bengaluru Blasters',
    target: null,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    currentOver: 1,
    deliveryInOver: 0,
    strikerIdx: 0,
    nonStrikerIdx: 1,
    nextBatterIdx: 2,
    bowlerIdx: 0,
    ...overrides,
  };
}

describe('Phase 2: Scoring Unit Tests', () => {
  it('formats overs from legal balls and computes run rate', () => {
    assert.equal(formatOvers(0), '0.0');
    assert.equal(formatOvers(5), '0.5');
    assert.equal(formatOvers(6), '1.0');
    assert.equal(formatOvers(13), '2.1');
    assert.equal(calcRunRate(0, 0), 0);
    assert.equal(calcRunRate(12, 6), 12);
    assert.equal(calcRunRate(15, 10), 9);
  });

  it('handles wides and no-balls without advancing legal balls', () => {
    const s0 = makeState();
    const wide = applyBall(s0, { runsOffBat: 0, extraType: 'wide', extraRuns: 1 });
    assert.equal(wide.nextState.runs, 1);
    assert.equal(wide.nextState.legalBalls, 0);
    assert.equal(wide.ball.isLegal, false);
    assert.equal(wide.nextState.deliveryInOver, 1);
    assert.equal(wide.nextState.strikerIdx, 0);

    const noBall = applyBall(wide.nextState, {
      runsOffBat: 1,
      extraType: 'no_ball',
      extraRuns: 1,
    });
    assert.equal(noBall.nextState.runs, 3);
    assert.equal(noBall.nextState.legalBalls, 0);
    assert.equal(noBall.ball.isLegal, false);
    assert.equal(noBall.nextState.strikerIdx, 1); // rotated on odd bat run
  });

  it('rotates strike on odd runs and again at end of over, changing bowler', () => {
    let s = makeState();
    // 5 dot balls + 1 single on 6th ball => single rotates (0->1), end of over rotates back (1->0)
    for (let i = 0; i < 5; i += 1) {
      s = applyBall(s, { runsOffBat: 0 }).nextState;
    }
    const lastBall = applyBall(s, { runsOffBat: 1 });
    assert.equal(lastBall.ball.overCompleted, true);
    assert.equal(lastBall.nextState.legalBalls, 6);
    assert.equal(lastBall.nextState.currentOver, 2);
    assert.equal(lastBall.nextState.deliveryInOver, 0);
    assert.equal(lastBall.nextState.strikerIdx, 0);
    assert.equal(lastBall.nextState.bowlerIdx, 1);
  });

  it('replaces striker on wicket and ends innings on 10 wickets (all out)', () => {
    const s = makeState({ wickets: 8, nextBatterIdx: 9 });
    const w9 = applyBall(s, { runsOffBat: 0, isWicket: true, wicketType: 'bowled' });
    assert.equal(w9.nextState.wickets, 9);
    assert.equal(w9.nextState.strikerIdx, 9);
    assert.equal(w9.nextState.status, 'live');

    const w10 = applyBall(w9.nextState, { runsOffBat: 0, isWicket: true, wicketType: 'caught' });
    assert.equal(w10.nextState.wickets, 10);
    assert.equal(w10.nextState.status, 'innings_break');
    assert.equal(w10.ball.eventType, 'innings_end');
    assert.equal(w10.nextState.target, 1);
  });

  it('completes a chase when runs reach target and rolls over to next game_no', () => {
    const s = makeState({
      innings: 2,
      battingTeam: 'Bengaluru Blasters',
      bowlingTeam: 'Mumbai Meteors',
      target: 10,
      runs: 6,
    });
    const win = applyBall(s, { runsOffBat: 4 });
    assert.equal(win.nextState.status, 'completed');
    assert.equal(win.ball.eventType, 'match_end');
    assert.equal(win.nextState.runs, 10);

    const nextGame = prepareNextPhase(win.nextState);
    assert.equal(nextGame.gameNo, 2);
    assert.equal(nextGame.innings, 1);
    assert.equal(nextGame.target, null);
    assert.equal(nextGame.runs, 0);
    assert.equal(nextGame.currentOver, 1);
    assert.equal(nextGame.battingTeam, 'Mumbai Meteors');
  });
});

describe('Phase 2: Simulator & Match Endpoints', () => {
  let server;
  let baseUrl;
  let adminToken;
  let fanToken;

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
    await pool.query('DELETE FROM balls');
    await pool.query(
      `UPDATE matches
       SET status='live', game_no=1, innings=1, overs_per_innings=1,
           batting_team=team_a, bowling_team=team_b, target=NULL,
           runs=0, wickets=0, legal_balls=0, current_over=1, delivery_in_over=0,
           striker_idx=0, non_striker_idx=1, next_batter_idx=2, bowler_idx=0, last_seq=0
       WHERE id='demo'`
    );
    await pool.query("DELETE FROM users WHERE role = 'fan'");

    server = http.createServer(createApp());
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    const adminLogin = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
    });
    adminToken = adminLogin.body.token;

    const fanSignup = await req('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        email: 'simfan@example.com',
        password: 'password123',
        name: 'Sim Fan',
      }),
    });
    fanToken = fanSignup.body.token;
  });

  after(async () => {
    await pool.query('DELETE FROM balls');
    await pool.query("DELETE FROM users WHERE role = 'fan'");
    await pool.query('UPDATE matches SET overs_per_innings=$1 WHERE id=$2', [
      config.simulatorOversPerInnings,
      'demo',
    ]);
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  });

  it('POST /api/matches/:id/simulate is admin-only', async () => {
    const noAuth = await req('/api/matches/demo/simulate', { method: 'POST' });
    assert.equal(noAuth.status, 401);

    const fanRes = await req('/api/matches/demo/simulate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
    });
    assert.equal(fanRes.status, 403);

    const adminRes = await req('/api/matches/demo/simulate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.body.ball.type, 'ball');
    assert.equal(Number.isInteger(adminRes.body.ball.seq), true);
  });

  it('loops forever across innings and games while keeping seq monotonic and scoping default ball list to current innings', async () => {
    // 1 over per innings -> simulate enough deterministic legal balls to roll into game 2
    const seqs = [];
    let sawGame2 = false;
    let firstGameEndSeq = 0;

    for (let i = 0; i < 16; i += 1) {
      const res = await stepMatch('demo', {
        outcome: { runsOffBat: 1, extraType: null, extraRuns: 0 },
      });
      seqs.push(res.ball.seq);
      if (res.ball.gameNo === 1 && res.ball.innings === 1) {
        firstGameEndSeq = res.ball.seq;
      }
      if (res.ball.gameNo === 2) {
        sawGame2 = true;
        break;
      }
    }

    assert.equal(sawGame2, true, 'expected simulator to roll over to game_no 2');
    for (let i = 1; i < seqs.length; i += 1) {
      assert.ok(seqs[i] > seqs[i - 1], 'seq must strictly increase forever');
    }

    // Without ?since=, only current innings (game 2 innings 1) is returned
    const currentOnly = await req('/api/matches/demo/balls');
    assert.equal(currentOnly.status, 200);
    assert.ok(currentOnly.body.balls.length > 0);
    assert.ok(currentOnly.body.balls.every((b) => b.gameNo === 2 && b.innings === 1));

    // With ?since=0, ALL balls across game 1 and game 2 are returned in order
    const allBalls = await req('/api/matches/demo/balls?since=0');
    assert.equal(allBalls.status, 200);
    assert.ok(allBalls.body.balls.length > currentOnly.body.balls.length);
    assert.ok(allBalls.body.balls.some((b) => b.seq <= firstGameEndSeq));
    for (let i = 1; i < allBalls.body.balls.length; i += 1) {
      assert.ok(allBalls.body.balls[i].seq > allBalls.body.balls[i - 1].seq);
    }

    // GET /api/matches reflects live game 2 state
    const matchesRes = await req('/api/matches');
    assert.equal(matchesRes.status, 200);
    assert.equal(matchesRes.body.matches[0].id, 'demo');
    assert.equal(matchesRes.body.matches[0].gameNo, 2);

    // GET /api/matches/demo/scorecard computes batting, bowling, extras & FoW
    const scRes = await req('/api/matches/demo/scorecard');
    assert.equal(scRes.status, 200);
    assert.equal(scRes.body.gameNo, 2);
    assert.ok(scRes.body.innings.length >= 1);
    const inn1 = scRes.body.innings[0];
    assert.ok(Array.isArray(inn1.batters) && inn1.batters.length >= 2);
    assert.ok(Array.isArray(inn1.bowlers) && inn1.bowlers.length >= 1);
    assert.equal(typeof inn1.extras.total, 'number');
    assert.ok(Array.isArray(inn1.fallOfWickets));
  });

  it('PostgreSQL advisory lock allows only one simulator leader at a time', async () => {
    const lock1 = await tryAcquireSimulatorLock(928374999);
    const lock2 = await tryAcquireSimulatorLock(928374999);
    assert.equal(lock1.acquired, true);
    assert.equal(lock2.acquired, false);
    await lock1.release();

    const lock3 = await tryAcquireSimulatorLock(928374999);
    assert.equal(lock3.acquired, true);
    await lock3.release();
  });
});
