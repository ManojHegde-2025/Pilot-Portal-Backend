/**
 * Lightweight in-memory fixed-window rate limiter keyed by custom keyGenerator or user ID + client IP.
 */
function createRateLimiter({ windowMs, max, message, keyGenerator }) {
  const buckets = new Map();

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }, Math.max(windowMs, 60000));

  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  const middleware = (req, res, next) => {
    const now = Date.now();
    const ipPart = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    let key;
    if (typeof keyGenerator === 'function') {
      key = keyGenerator(req, ipPart);
    } else {
      const userPart = req.user && req.user._id ? String(req.user._id) : 'anon';
      key = `${userPart}:${ipPart}`;
    }

    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, max - entry.count);
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(remaining));

    if (entry.count > max) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: message || 'Too many requests. Please try again later.',
        retryAfterSeconds,
      });
    }

    return next();
  };

  middleware.clear = () => buckets.clear();
  return middleware;
}

module.exports = { createRateLimiter };
