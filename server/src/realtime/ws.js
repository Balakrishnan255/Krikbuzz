import { WebSocketServer, WebSocket } from 'ws';
import { query } from '../db/pool.js';
import { mapBallRow } from '../cricket/simulator.js';
import { matchChannel } from './pubsub.js';

function sendJson(ws, data) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(typeof data === 'string' ? data : JSON.stringify(data));
  }
}

/**
 * Attaches /ws?matchId=<id>&since=<seq> to an HTTP server.
 *
 * Gap-free, duplicate-free reconnect algorithm:
 * 1. Register the socket as "replaying" and subscribe to pub/sub FIRST so any live
 *    ball arriving during the DB query is buffered (not lost or sent out of order).
 * 2. Load missed balls from Postgres (seq > since, or current innings if since omitted).
 * 3. Send DB rows in ascending seq order, updating lastSentSeq.
 * 4. Drain buffered pub/sub events, sending only balls with seq > lastSentSeq.
 * 5. Switch to live mode, continuing to deduplicate balls with seq <= lastSentSeq.
 */
export function attachWebSocketServer(server, pubsub) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const rooms = new Map(); // matchId -> { clients: Set<ClientState>, unsubscribe }

  async function ensureRoom(matchId) {
    let room = rooms.get(matchId);
    if (room) return room;

    room = { clients: new Set(), unsubscribe: null };
    rooms.set(matchId, room);

    room.unsubscribe = await pubsub.subscribe(matchChannel(matchId), (event) => {
      // Pre-serialize once for fast fan-out to 50+ clients.
      const raw = event.type === 'ball' ? null : JSON.stringify(event);

      for (const client of room.clients) {
        if (client.replaying) {
          client.buffer.push(event);
          continue;
        }
        if (event.type === 'ball') {
          if (event.seq <= client.lastSentSeq) continue;
          client.lastSentSeq = event.seq;
          sendJson(client.ws, event);
        } else {
          sendJson(client.ws, raw);
        }
      }
    });

    return room;
  }

  function removeClient(matchId, client) {
    const room = rooms.get(matchId);
    if (!room) return;
    room.clients.delete(client);
    if (room.clients.size === 0) {
      const unsub = room.unsubscribe;
      rooms.delete(matchId);
      if (unsub) {
        Promise.resolve(unsub()).catch(() => {});
      }
    }
  }

  wss.on('connection', async (ws, req) => {
    const url = new URL(req.url || '/ws', 'http://localhost');
    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceParam = url.searchParams.get('since');

    let since = null;
    if (sinceParam !== null && sinceParam !== '') {
      const parsed = Number(sinceParam);
      if (!Number.isInteger(parsed) || parsed < 0) {
        ws.close(4400, 'since must be a non-negative integer');
        return;
      }
      since = parsed;
    }

    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const client = {
      ws,
      replaying: true,
      buffer: [],
      lastSentSeq: since ?? -1,
    };

    let room;
    try {
      room = await ensureRoom(matchId);
      room.clients.add(client);

      ws.on('close', () => removeClient(matchId, client));
      ws.on('error', () => removeClient(matchId, client));

      const matchRes = await query(
        'SELECT id, game_no, innings FROM matches WHERE id = $1',
        [matchId]
      );
      if (!matchRes.rows[0]) {
        removeClient(matchId, client);
        ws.close(4404, 'Match not found');
        return;
      }

      let rows;
      if (since !== null) {
        const res = await query(
          `SELECT * FROM balls
           WHERE match_id = $1 AND seq > $2
           ORDER BY seq ASC`,
          [matchId, since]
        );
        rows = res.rows;
      } else {
        const { game_no: gameNo, innings } = matchRes.rows[0];
        const res = await query(
          `SELECT * FROM balls
           WHERE match_id = $1 AND game_no = $2 AND innings = $3
           ORDER BY seq ASC`,
          [matchId, gameNo, innings]
        );
        rows = res.rows;
      }

      if (ws.readyState !== WebSocket.OPEN) {
        removeClient(matchId, client);
        return;
      }

      for (const row of rows) {
        const ball = mapBallRow(row);
        if (ball.seq > client.lastSentSeq) {
          client.lastSentSeq = ball.seq;
          sendJson(ws, ball);
        }
      }

      // Flush events that arrived while replaying from Postgres.
      const buffered = client.buffer;
      client.buffer = [];

      const ballEvents = buffered
        .filter((e) => e.type === 'ball')
        .sort((a, b) => a.seq - b.seq);
      const otherEvents = buffered.filter((e) => e.type !== 'ball');

      for (const event of ballEvents) {
        if (event.seq > client.lastSentSeq) {
          client.lastSentSeq = event.seq;
          sendJson(ws, event);
        }
      }
      for (const event of otherEvents) {
        sendJson(ws, event);
      }

      client.replaying = false;
    } catch (err) {
      console.error('WebSocket connection setup error:', err);
      removeClient(matchId, client);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, 'Internal server error');
      }
    }
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30_000);
  heartbeat.unref?.();

  wss.on('close', () => clearInterval(heartbeat));

  return {
    wss,
    async close() {
      clearInterval(heartbeat);
      for (const room of rooms.values()) {
        if (room.unsubscribe) await Promise.resolve(room.unsubscribe()).catch(() => {});
      }
      rooms.clear();
      await new Promise((resolve) => wss.close(resolve));
    },
  };
}
