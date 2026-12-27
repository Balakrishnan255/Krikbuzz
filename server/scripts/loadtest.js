import WebSocket from 'ws';

const BASE_HTTP = process.env.BASE_URL || 'http://127.0.0.1:4000';
const BASE_WS = BASE_HTTP.replace(/^http/, 'ws');
const CLIENTS = Number(process.env.CLIENTS || 50);
const MATCH_ID = process.env.MATCH_ID || 'demo';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@krikbuzz.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin-change-me';

async function main() {
  const loginRes = await fetch(`${BASE_HTTP}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  if (!loginRes.ok) {
    throw new Error(`Admin login failed (${loginRes.status})`);
  }
  const { token } = await loginRes.json();

  const matchRes = await fetch(`${BASE_HTTP}/api/matches`);
  const { matches } = await matchRes.json();
  const match = matches.find((m) => m.id === MATCH_ID);
  const since = match ? match.lastSeq : 0;

  console.log(`Connecting ${CLIENTS} WebSocket clients to ${BASE_WS}/ws?matchId=${MATCH_ID}&since=${since}...`);

  const clients = await Promise.all(
    Array.from({ length: CLIENTS }, (_, idx) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`${BASE_WS}/ws?matchId=${MATCH_ID}&since=${since}`);
        const state = { idx, ws, receivedAt: null, seq: null };
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'ball' && state.receivedAt === null) {
            state.receivedAt = Date.now();
            state.seq = msg.seq;
          }
        });
        ws.once('open', () => resolve(state));
        ws.once('error', reject);
      })
    )
  );

  await new Promise((r) => setTimeout(r, 150));

  const start = Date.now();
  const simRes = await fetch(`${BASE_HTTP}/api/matches/${MATCH_ID}/simulate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!simRes.ok) {
    throw new Error(`Simulate failed (${simRes.status})`);
  }
  const { ball } = await simRes.json();

  const deadline = start + 5000;
  while (Date.now() < deadline && clients.some((c) => c.receivedAt === null)) {
    await new Promise((r) => setTimeout(r, 10));
  }

  const received = clients.filter((c) => c.receivedAt !== null);
  const latencies = received.map((c) => c.receivedAt - start).sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length * 0.5)] ?? -1;
  const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? -1;
  const max = latencies.at(-1) ?? -1;

  for (const c of clients) c.ws.close();

  console.log(
    JSON.stringify(
      {
        clients: CLIENTS,
        received: received.length,
        expectedSeq: ball.seq,
        allMatchedSeq: received.every((c) => c.seq === ball.seq),
        p50Ms: p50,
        p95Ms: p95,
        maxMs: max,
        under1s: received.length === CLIENTS && max < 1000,
      },
      null,
      2
    )
  );

  if (received.length !== CLIENTS || max >= 1000) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Load test failed:', err.message);
  process.exit(1);
});
