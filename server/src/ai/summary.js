import { query } from '../db/pool.js';
import { calcRunRate, formatOvers } from '../cricket/scoring.js';
import { extractJson, generateText, isLlmConfigured } from './client.js';

export function computeInningsFacts(balls, battingTeam, innings, target = null) {
  const runs = balls.reduce((sum, b) => sum + b.total_runs, 0);
  const wickets = balls.filter((b) => b.is_wicket).length;
  const legalBalls = balls.filter((b) => b.is_legal).length;
  const fours = balls.filter((b) => b.runs_off_bat === 4).length;
  const sixes = balls.filter((b) => b.runs_off_bat === 6).length;
  const extras = balls.reduce((sum, b) => sum + b.extra_runs, 0);

  const batters = new Map();
  const bowlers = new Map();
  for (const b of balls) {
    const bt = batters.get(b.batter_name) || { name: b.batter_name, runs: 0, balls: 0 };
    bt.runs += b.runs_off_bat;
    if (b.extra_type !== 'wide') bt.balls += 1;
    batters.set(b.batter_name, bt);

    const bw = bowlers.get(b.bowler_name) || { name: b.bowler_name, runs: 0, legalBalls: 0, wickets: 0 };
    bw.runs += b.total_runs;
    if (b.is_legal) bw.legalBalls += 1;
    if (b.is_wicket) bw.wickets += 1;
    bowlers.set(b.bowler_name, bw);
  }

  const topBatter = [...batters.values()].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const bestBowler =
    [...bowlers.values()].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] || null;

  return {
    innings,
    battingTeam,
    runs,
    wickets,
    overs: formatOvers(legalBalls),
    runRate: calcRunRate(runs, legalBalls),
    fours,
    sixes,
    extras,
    target,
    topBatter,
    bestBowler,
  };
}

export function buildTemplateHighlights(facts) {
  const h1 = `${facts.battingTeam} finished on ${facts.runs}/${facts.wickets} in ${facts.overs} overs (RR ${facts.runRate}).`;
  const h2 = facts.topBatter
    ? `${facts.topBatter.name} led the batting with ${facts.topBatter.runs} off ${facts.topBatter.balls} balls (${facts.fours} fours, ${facts.sixes} sixes).`
    : `Boundaries tallied ${facts.fours} fours and ${facts.sixes} sixes with ${facts.extras} extras.`;
  const h3 = facts.bestBowler
    ? `${facts.bestBowler.name} topped the bowling with ${facts.bestBowler.wickets}/${facts.bestBowler.runs} in ${formatOvers(facts.bestBowler.legalBalls)} overs.`
    : `Extras conceded across the innings: ${facts.extras}.`;
  return [h1, h2, h3];
}

export async function generateInningsSummary({ matchId, gameNo, innings, target = null }) {
  const { rows: balls } = await query(
    `SELECT * FROM balls
     WHERE match_id = $1 AND game_no = $2 AND innings = $3
     ORDER BY seq ASC`,
    [matchId, gameNo, innings]
  );
  if (balls.length === 0) return null;

  const facts = computeInningsFacts(balls, balls[0].batting_team, innings, target);
  let highlights = buildTemplateHighlights(facts);
  let source = 'template';

  if (isLlmConfigured()) {
    const raw = await generateText({
      system:
        'Turn the provided cricket innings facts JSON into exactly 3 concise highlight sentences. Use ONLY the numbers in the facts. Reply ONLY with JSON: {"highlights":["...","...","..."]}.',
      prompt: JSON.stringify(facts),
      maxTokens: 180,
      temperature: 0.3,
    });
    const parsed = extractJson(raw);
    if (
      parsed &&
      Array.isArray(parsed.highlights) &&
      parsed.highlights.length === 3 &&
      parsed.highlights.every((h) => typeof h === 'string' && h.trim().length > 0)
    ) {
      highlights = parsed.highlights.map((h) => h.trim());
      source = 'ai';
    }
  }

  const { rows } = await query(
    `INSERT INTO innings_summaries (
       match_id, game_no, innings, batting_team, runs, wickets, overs, facts, highlights, source
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10)
     ON CONFLICT (match_id, game_no, innings) DO UPDATE
       SET runs = EXCLUDED.runs,
           wickets = EXCLUDED.wickets,
           overs = EXCLUDED.overs,
           facts = EXCLUDED.facts,
           highlights = EXCLUDED.highlights,
           source = EXCLUDED.source
     RETURNING *`,
    [
      matchId,
      gameNo,
      innings,
      facts.battingTeam,
      facts.runs,
      facts.wickets,
      facts.overs,
      JSON.stringify(facts),
      JSON.stringify(highlights),
      source,
    ]
  );

  const row = rows[0];
  return {
    matchId: row.match_id,
    gameNo: row.game_no,
    innings: row.innings,
    battingTeam: row.batting_team,
    runs: row.runs,
    wickets: row.wickets,
    overs: row.overs,
    facts: row.facts,
    highlights: row.highlights,
    source: row.source,
    createdAt: row.created_at,
  };
}

export async function getLatestInningsSummary(matchId) {
  const { rows } = await query(
    `SELECT * FROM innings_summaries
     WHERE match_id = $1
     ORDER BY game_no DESC, innings DESC
     LIMIT 1`,
    [matchId]
  );
  if (!rows[0]) return null;
  const r = rows[0];
  return {
    matchId: r.match_id,
    gameNo: r.game_no,
    innings: r.innings,
    battingTeam: r.batting_team,
    runs: r.runs,
    wickets: r.wickets,
    overs: r.overs,
    facts: r.facts,
    highlights: r.highlights,
    source: r.source,
    createdAt: r.created_at,
  };
}
