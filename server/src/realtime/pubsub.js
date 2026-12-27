import { EventEmitter } from 'node:events';
import { createClient } from 'redis';

export function matchChannel(matchId) {
  return `krikbuzz:match:${matchId}`;
}

/**
 * Creates a real Redis pub/sub client pair (one publisher, one subscriber).
 * Multiple server instances share events over Redis channels.
 */
export async function createRedisPubSub(redisUrl) {
  let initialConnected = false;
  const socketOptions = {
    connectTimeout: 2500,
    reconnectStrategy: (retries) => {
      if (!initialConnected && retries >= 2) return false;
      return Math.min(retries * 200, 3000);
    },
  };

  const pub = createClient({
    url: redisUrl,
    socket: {
      ...socketOptions,
      ...(/^rediss:\/\//i.test(redisUrl) ? { tls: true } : {}),
    },
  });
  const sub = pub.duplicate();

  pub.on('error', (err) => console.error('Redis pub error:', err.message));
  sub.on('error', (err) => console.error('Redis sub error:', err.message));

  try {
    await Promise.all([pub.connect(), sub.connect()]);
    initialConnected = true;
  } catch (err) {
    await Promise.allSettled([pub.disconnect(), sub.disconnect()]);
    throw err;
  }

  const channelHandlers = new Map();

  return {
    mode: 'redis',
    redisClient: pub,
    async publish(channel, message) {
      await pub.publish(channel, JSON.stringify(message));
    },
    async subscribe(channel, handler) {
      let handlers = channelHandlers.get(channel);
      if (!handlers) {
        handlers = new Set();
        channelHandlers.set(channel, handlers);
        await sub.subscribe(channel, (raw) => {
          let parsed;
          try {
            parsed = JSON.parse(raw);
          } catch {
            return;
          }
          for (const fn of handlers) {
            fn(parsed);
          }
        });
      }
      handlers.add(handler);
      return async () => {
        const set = channelHandlers.get(channel);
        if (!set) return;
        set.delete(handler);
        if (set.size === 0) {
          channelHandlers.delete(channel);
          await sub.unsubscribe(channel);
        }
      };
    },
    async close() {
      await Promise.allSettled([sub.quit(), pub.quit()]);
    },
  };
}

/**
 * In-memory pub/sub bus with the exact same interface as createRedisPubSub.
 * Used for unit tests or when explicitly opted into single-process dev mode.
 */
export function createMemoryPubSub(sharedEmitter = new EventEmitter()) {
  sharedEmitter.setMaxListeners(100);
  return {
    mode: 'memory',
    async publish(channel, message) {
      // Deliver asynchronously on next microtask/tick to mimic real Redis network delivery.
      queueMicrotask(() => {
        sharedEmitter.emit(channel, message);
      });
    },
    async subscribe(channel, handler) {
      sharedEmitter.on(channel, handler);
      return async () => {
        sharedEmitter.off(channel, handler);
      };
    },
    async close() {},
  };
}
