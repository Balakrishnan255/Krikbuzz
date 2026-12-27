import { getTeamRoster } from './teams.js';

export const BALLS_PER_OVER = 6;
export const MAX_WICKETS = 10;

export function formatOvers(legalBalls) {
  const completedOvers = Math.floor(legalBalls / BALLS_PER_OVER);
  const ballsInOver = legalBalls % BALLS_PER_OVER;
  return `${completedOvers}.${ballsInOver}`;
}

export function calcRunRate(runs, legalBalls) {
  if (legalBalls <= 0) return 0;
  return Number(((runs * BALLS_PER_OVER) / legalBalls).toFixed(2));
}

export function generateDeliveryOutcome(rng = Math.random) {
  const r = rng();
  if (r < 0.06) return { runsOffBat: 0, extraType: 'wide', extraRuns: 1 };
  if (r < 0.08) return { runsOffBat: 0, extraType: 'wide', extraRuns: 2 };
  if (r < 0.11) {
    const batRuns = rng() < 0.35 ? 4 : rng() < 0.5 ? 1 : 0;
    return { runsOffBat: batRuns, extraType: 'no_ball', extraRuns: 1 };
  }
  if (r < 0.18) {
    const wicketTypes = ['bowled', 'caught', 'lbw', 'run_out'];
    const wicketType = wicketTypes[Math.floor(rng() * wicketTypes.length)];
    return { runsOffBat: 0, extraType: null, extraRuns: 0, isWicket: true, wicketType };
  }
  if (r < 0.42) return { runsOffBat: 0, extraType: null, extraRuns: 0 };
  if (r < 0.68) return { runsOffBat: 1, extraType: null, extraRuns: 0 };
  if (r < 0.79) return { runsOffBat: 2, extraType: null, extraRuns: 0 };
  if (r < 0.91) return { runsOffBat: 4, extraType: null, extraRuns: 0 };
  return { runsOffBat: 6, extraType: null, extraRuns: 0 };
}

export function buildTemplateCommentary(ball) {
  const prefix = `${formatOvers(ball.scoreLegalBalls)} ${ball.bowlerName} to ${ball.batterName}:`;
  if (ball.isWicket) {
    return `${prefix} OUT (${ball.wicketType || 'wicket'})! Big breakthrough for ${ball.bowlingTeam}.`;
  }
  if (ball.extraType === 'wide') {
    return `${prefix} Wide ball, ${ball.extraRuns} extra run${ball.extraRuns > 1 ? 's' : ''}.`;
  }
  if (ball.extraType === 'no_ball') {
    const hit = ball.runsOffBat > 0 ? ` and ${ball.runsOffBat} off the bat` : '';
    return `${prefix} No-ball! 1 extra${hit}.`;
  }
  if (ball.runsOffBat === 6) return `${prefix} SIX! Launched high over the ropes.`;
  if (ball.runsOffBat === 4) return `${prefix} FOUR! Cracked cleanly to the boundary.`;
  if (ball.runsOffBat === 0) return `${prefix} Dot ball, tight line and length.`;
  return `${prefix} ${ball.runsOffBat} run${ball.runsOffBat > 1 ? 's' : ''} taken.`;
}

/**
 * Pure state transition for one delivery.
 * Throws nothing and mutates nothing — easy to unit test.
 */
export function applyBall(state, outcome) {
  const battingRoster = getTeamRoster(state.battingTeam);
  const bowlingRoster = getTeamRoster(state.bowlingTeam);

  const runsOffBat = Number(outcome.runsOffBat || 0);
  const extraType = outcome.extraType || null;
  const extraRuns = Number(outcome.extraRuns || 0);
  const isLegal = extraType !== 'wide' && extraType !== 'no_ball';
  const isWicket = Boolean(outcome.isWicket) && isLegal;
  const wicketType = isWicket ? outcome.wicketType || 'caught' : null;
  const totalRuns = runsOffBat + extraRuns;

  const batterName = battingRoster.batters[state.strikerIdx] || 'Batter';
  const bowlerName = bowlingRoster.bowlers[state.bowlerIdx % bowlingRoster.bowlers.length];

  const overNo = state.currentOver; // 1-indexed
  const deliveryIndex = state.deliveryInOver + 1;
  const nextRuns = state.runs + totalRuns;
  const nextWickets = state.wickets + (isWicket ? 1 : 0);
  const nextLegalBalls = state.legalBalls + (isLegal ? 1 : 0);
  const legalBallNo = isLegal ? ((nextLegalBalls - 1) % BALLS_PER_OVER) + 1 : null;
  const runRate = calcRunRate(nextRuns, nextLegalBalls);

  let strikerIdx = state.strikerIdx;
  let nonStrikerIdx = state.nonStrikerIdx;
  let nextBatterIdx = state.nextBatterIdx;
  let bowlerIdx = state.bowlerIdx;
  let currentOver = state.currentOver;
  let deliveryInOver = deliveryIndex;

  // 1. Mid-ball strike rotation (odd runs off bat, or odd running extras on a wide)
  const runningRuns = extraType === 'wide' ? Math.max(0, extraRuns - 1) : runsOffBat;
  if (!isWicket && runningRuns % 2 === 1) {
    [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
  }

  // 2. Wicket replacement
  if (isWicket && nextWickets < MAX_WICKETS) {
    strikerIdx = Math.min(nextBatterIdx, battingRoster.batters.length - 1);
    nextBatterIdx = Math.min(nextBatterIdx + 1, battingRoster.batters.length - 1);
  }

  // 3. Check innings / match completion
  const maxLegalBalls = state.oversPerInnings * BALLS_PER_OVER;
  const isAllOut = nextWickets >= MAX_WICKETS;
  const isOversDone = nextLegalBalls >= maxLegalBalls;
  const isChaseComplete =
    state.innings === 2 && state.target !== null && nextRuns >= state.target;

  let status = 'live';
  let eventType = 'ball';
  let target = state.target;

  if (state.innings === 1 && (isAllOut || isOversDone)) {
    status = 'innings_break';
    eventType = 'innings_end';
    target = nextRuns + 1;
  } else if (state.innings === 2 && (isChaseComplete || isAllOut || isOversDone)) {
    status = 'completed';
    eventType = 'match_end';
  } else if (isLegal && nextLegalBalls % BALLS_PER_OVER === 0) {
    // 4. End of over: rotate strike, change bowler, advance 1-indexed over counter
    [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
    bowlerIdx = (bowlerIdx + 1) % bowlingRoster.bowlers.length;
    currentOver = state.currentOver + 1;
    deliveryInOver = 0;
  }

  const strikerName = battingRoster.batters[strikerIdx] || 'Batter';
  const nonStrikerName = battingRoster.batters[nonStrikerIdx] || 'Batter';

  const ball = {
    matchId: state.id,
    gameNo: state.gameNo,
    innings: state.innings,
    overNo,
    deliveryIndex,
    legalBallNo,
    battingTeam: state.battingTeam,
    bowlingTeam: state.bowlingTeam,
    batterName,
    bowlerName,
    runsOffBat,
    extraType,
    extraRuns,
    totalRuns,
    isLegal,
    isWicket,
    wicketType,
    scoreRuns: nextRuns,
    scoreWickets: nextWickets,
    scoreLegalBalls: nextLegalBalls,
    scoreOvers: formatOvers(nextLegalBalls),
    scoreRunRate: runRate,
    scoreTarget: target,
    strikerName,
    nonStrikerName,
    eventType,
    overCompleted: isLegal && nextLegalBalls % BALLS_PER_OVER === 0,
  };
  ball.commentary = buildTemplateCommentary(ball);

  const nextState = {
    ...state,
    status,
    target,
    runs: nextRuns,
    wickets: nextWickets,
    legalBalls: nextLegalBalls,
    currentOver,
    deliveryInOver,
    strikerIdx,
    nonStrikerIdx,
    nextBatterIdx,
    bowlerIdx,
  };

  return { ball, nextState };
}

/**
 * Transitions a match from innings_break -> innings 2, or completed -> next game innings 1.
 */
export function prepareNextPhase(state) {
  if (state.status === 'innings_break') {
    return {
      ...state,
      status: 'live',
      innings: 2,
      battingTeam: state.teamB,
      bowlingTeam: state.teamA,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      currentOver: 1,
      deliveryInOver: 0,
      strikerIdx: 0,
      nonStrikerIdx: 1,
      nextBatterIdx: 2,
      bowlerIdx: 0,
    };
  }

  if (state.status === 'completed') {
    return {
      ...state,
      status: 'live',
      gameNo: state.gameNo + 1,
      innings: 1,
      battingTeam: state.teamA,
      bowlingTeam: state.teamB,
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
    };
  }

  return state;
}
