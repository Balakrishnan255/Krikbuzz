import { calcRunRate, formatOvers } from './scoring.js';

/**
 * Computes a complete batting & bowling scorecard for one innings purely from ball rows.
 */
export function computeInningsScorecard(balls, { innings, battingTeam, bowlingTeam, strikerName, nonStrikerName, isCurrentInnings } = {}) {
  const battersMap = new Map();
  const bowlersMap = new Map();
  const fallOfWickets = [];

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let wides = 0;
  let noBalls = 0;

  const ensureBatter = (name) => {
    if (!battersMap.has(name)) {
      battersMap.set(name, {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        isOut: false,
        dismissal: 'not out',
      });
    }
    return battersMap.get(name);
  };

  const ensureBowler = (name) => {
    if (!bowlersMap.has(name)) {
      bowlersMap.set(name, {
        name,
        legalBalls: 0,
        runs: 0,
        wickets: 0,
        wides: 0,
        noBalls: 0,
      });
    }
    return bowlersMap.get(name);
  };

  for (const b of balls) {
    runs += b.total_runs;
    if (b.is_legal) legalBalls += 1;
    if (b.extra_type === 'wide') wides += b.extra_runs;
    if (b.extra_type === 'no_ball') noBalls += b.extra_runs;

    const batter = ensureBatter(b.batter_name);
    batter.runs += b.runs_off_bat;
    if (b.extra_type !== 'wide') batter.balls += 1;
    if (b.runs_off_bat === 4) batter.fours += 1;
    if (b.runs_off_bat === 6) batter.sixes += 1;

    const bowler = ensureBowler(b.bowler_name);
    bowler.runs += b.total_runs;
    if (b.is_legal) bowler.legalBalls += 1;
    if (b.extra_type === 'wide') bowler.wides += 1;
    if (b.extra_type === 'no_ball') bowler.noBalls += 1;

    if (b.is_wicket) {
      wickets += 1;
      batter.isOut = true;
      batter.dismissal = `${b.wicket_type || 'out'} b ${b.bowler_name}`;
      bowler.wickets += 1;
      fallOfWickets.push({
        wicketNo: wickets,
        score: `${runs}/${wickets}`,
        overs: formatOvers(legalBalls),
        batter: b.batter_name,
        bowler: b.bowler_name,
        wicketType: b.wicket_type || 'wicket',
      });
    }
  }

  // Ensure the non-striker currently at the crease appears even before facing a ball.
  if (isCurrentInnings) {
    if (strikerName) ensureBatter(strikerName);
    if (nonStrikerName) ensureBatter(nonStrikerName);
  }

  const batters = [...battersMap.values()].map((bt) => ({
    ...bt,
    strikeRate: bt.balls > 0 ? Number(((bt.runs / bt.balls) * 100).toFixed(1)) : 0,
    onStrike: Boolean(isCurrentInnings && !bt.isOut && bt.name === strikerName),
    onCrease: Boolean(
      isCurrentInnings && !bt.isOut && (bt.name === strikerName || bt.name === nonStrikerName)
    ),
  }));

  const bowlers = [...bowlersMap.values()].map((bw) => ({
    ...bw,
    overs: formatOvers(bw.legalBalls),
    economy: calcRunRate(bw.runs, bw.legalBalls),
  }));

  return {
    innings,
    battingTeam: battingTeam || balls[0]?.batting_team || '',
    bowlingTeam: bowlingTeam || balls[0]?.bowling_team || '',
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: calcRunRate(runs, legalBalls),
    extras: {
      total: wides + noBalls,
      wides,
      noBalls,
    },
    batters,
    bowlers,
    fallOfWickets,
  };
}
