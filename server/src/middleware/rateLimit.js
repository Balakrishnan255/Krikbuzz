/**
 * Sliding-window per-user rate limiter.
 * Uses Redis sorted sets when available so limits apply across all instances;
 * falls back cleanly to an in-memory Map in single-process / test mode.
 */
export function createRateLimiter({ maxRequests = 5, windowMs = 10_000, redisClient = null } = {}) {
  const memoryBuckets = new Map();

  return async function checkRateLimit(key) {
    const now = Date.now();
    const cutoff = now - windowMs;

    if (redisClient?.isOpen) {
      const redisKey = `rl:${key}`;
      const member = `${now}-${Math.random().toString(36).slice(2, 8)}`;
      await redisClient.zRemRangeByScore(redisKey, 0, cutoff);
      const count = await redisClient.zCard(redisKey);
      if (count >= maxRequests) {
        return { allowed: false, retryAfterMs: windowMs };
      }
      await redisClient.zAdd(redisKey, { score: now, value: member });
      await redisClient.pExpire(redisKey, windowMs);
      return { allowed: true, remaining: maxRequests - count - 1 };
    }

    const timestamps = (memoryBuckets.get(key) || []).filter((ts) => ts > cutoff);
    if (timestamps.length >= maxRequests) {
      memoryBuckets.set(key, timestamps);
      const retryAfterMs = Math.max(0, windowMs - (now - timestamps[0]));
      return { allowed: false, retryAfterMs };
    }
    timestamps.push(now);
    memoryBuckets.set(key, timestamps);
    return { allowed: true, remaining: maxRequests - timestamps.length };
  };
}
