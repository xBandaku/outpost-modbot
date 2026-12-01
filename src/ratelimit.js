// Central API request queue. Sits in front of @fluxerjs/core's REST client so every call the bot makes
// (sends, deletes, role changes, fetches) goes through one place that stays under Fluxer's limits.
//
// What Fluxer enforces (source rev 226531c2, checked against the live API):
//   - a global limit of 50 requests per second per bot (1 s window),
//   - per-route buckets, e.g. 20 messages / 10 s per channel, 20 role changes / 10 s per server,
//   - X-RateLimit-Limit / -Remaining / -Reset / -Reset-After / -Bucket on success,
//   - 429 with { retry_after, global } plus Retry-After and X-RateLimit-Global / -Scope headers.
// What @fluxerjs/core 3.4 already does: reads those headers and waits when a bucket is empty.
// What it doesn't, and this adds: one-at-a-time queues per route bucket (so parallel calls can't
// stampede a bucket), pacing under the global limit, retrying 429s for every method (a 429 means the
// request was not carried out, so it is safe), jitter on every wait, and counters for !apistats.

const IDEMPOTENT = new Set(['GET', 'HEAD', 'OPTIONS']);
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** True for errors that mean "rate limited": the library's RateLimitError or any 429. */
export function isRateLimit(err) {
  return err?.name === 'RateLimitError' || err?.statusCode === 429 || err?.status === 429;
}

/** 5xx, timeouts and network failures: worth retrying, but only for requests that are safe to repeat. */
export function isTransient(err) {
  if (!err || isRateLimit(err)) return false;
  const status = err.statusCode ?? err.status;
  if (typeof status === 'number') return status >= 500 && status < 600;
  if (err.name === 'AbortError') return false; // a caller cancelled it
  return true; // fetch failed / socket closed / DNS hiccup
}

export class RateLimitQueue {
  /**
   * globalPerSecond: stay a little under Fluxer's 50/s. maxRetries: 429 retries per request.
   * transientRetries: 5xx/network retries for GETs. jitterMs: random extra wait so retries don't line up.
   */
  constructor({
    globalPerSecond = 45, maxRetries = 4, transientRetries = 3, jitterMs = 250, maxRetryAfterMs = 60_000,
    now = Date.now, sleep = defaultSleep, random = Math.random, log = (m) => console.warn(m),
  } = {}) {
    Object.assign(this, { globalPerSecond, maxRetries, transientRetries, jitterMs, maxRetryAfterMs, now, sleep, random, log });
    this.sent = []; // send times in the last second
    this.globalUntil = 0; // set by a global 429
    this.queues = new Map(); // bucket key -> tail promise
    this.counts = { requests: 0, limited: 0, globalLimited: 0, retries: 0, transientRetries: 0, failed: 0, maxWaitMs: 0, queued: 0 };
    this.routes = new Map(); // bucket key -> 429 count (for !apistats)
  }

  jitter() { return Math.floor(this.random() * this.jitterMs); }

  /** Waits until another request fits under the global per-second limit. */
  async globalSlot() {
    for (;;) {
      const t = this.now();
      if (this.globalUntil > t) { await this.sleep(this.globalUntil - t + this.jitter()); continue; }
      this.sent = this.sent.filter((s) => t - s < 1000);
      if (this.sent.length < this.globalPerSecond) { this.sent.push(t); return; }
      await this.sleep(1000 - (t - this.sent[0]) + 1);
    }
  }

  /**
   * Runs `send` (which performs one HTTP attempt) for a request in bucket `key`, in order with other
   * requests in that bucket. `bucketWait()` says how long the library's header tracking wants us to wait.
   */
  run(key, method, send, bucketWait = () => 0) {
    const prev = this.queues.get(key) ?? Promise.resolve();
    this.counts.queued++;
    const enqueued = this.now();
    const job = prev.catch(() => {}).then(async () => {
      this.counts.maxWaitMs = Math.max(this.counts.maxWaitMs, this.now() - enqueued);
      return this.attempt(key, method, send, bucketWait);
    }).finally(() => { this.counts.queued--; });
    const tail = job.catch(() => {});
    this.queues.set(key, tail);
    tail.then(() => { if (this.queues.get(key) === tail) this.queues.delete(key); });
    return job;
  }

  async attempt(key, method, send, bucketWait) {
    let limited = 0;
    let transient = 0;
    for (;;) {
      const wait = bucketWait();
      if (wait > 0) await this.sleep(wait + this.jitter());
      await this.globalSlot();
      this.counts.requests++;
      try {
        return await send();
      } catch (err) {
        if (isRateLimit(err)) {
          this.counts.limited++;
          this.routes.set(key, (this.routes.get(key) ?? 0) + 1);
          const ms = Math.min(this.maxRetryAfterMs, Math.max(0, Number(err.retryAfter ?? err.retry_after ?? 1) * 1000));
          if (err.global) { this.counts.globalLimited++; this.globalUntil = this.now() + ms; }
          if (limited++ >= this.maxRetries) { this.counts.failed++; throw err; }
          this.counts.retries++;
          this.log(`[ratelimit] 429 on ${key}${err.global ? ' (global)' : ''}; retrying in ${ms} ms`);
          await this.sleep(ms + this.jitter());
          continue;
        }
        if (IDEMPOTENT.has(method) && isTransient(err) && transient < this.transientRetries) {
          this.counts.transientRetries++;
          await this.sleep(500 * 2 ** transient++ + this.jitter());
          continue;
        }
        this.counts.failed++;
        throw err;
      }
    }
  }

  /** Numbers for !apistats. */
  stats() {
    const top = [...this.routes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    return { ...this.counts, active: this.queues.size, topLimited: top };
  }

  /**
   * Puts the queue in front of a @fluxerjs/rest REST instance. The library's own retries are turned
   * off (it would retry GET 429s with no jitter and never retry other methods); this queue owns them.
   */
  install(rest) {
    const rm = rest?.requestManager;
    if (!rm || rm.__queued) return false;
    const original = rm.request.bind(rm);
    rm.options.retryPolicy = () => 0;
    rm.request = (method, route, options = {}) => {
      const key = rm.getRouteHash(method, route);
      return this.run(key, method.toUpperCase(), () => original(method, route, options), () => rm.rateLimiter.getWaitTime(key));
    };
    rm.__queued = true;
    return true;
  }
}

/**
 * Small TTL cache with in-flight sharing: callers asking for the same key at the same time get one
 * request between them. Used for API reads that several handlers make in a burst (activity log).
 */
export class TtlCache {
  constructor({ ttlMs = 2000, max = 500, now = Date.now } = {}) {
    Object.assign(this, { ttlMs, max, now });
    this.items = new Map(); // key -> { at, promise }
    this.hits = 0;
    this.misses = 0;
  }

  get(key, load) {
    const hit = this.items.get(key);
    if (hit && this.now() - hit.at < this.ttlMs) { this.hits++; return hit.promise; }
    this.misses++;
    const promise = Promise.resolve().then(load);
    this.items.set(key, { at: this.now(), promise });
    promise.catch(() => this.items.delete(key)); // don't cache failures
    if (this.items.size > this.max) this.items.delete(this.items.keys().next().value);
    return promise;
  }

  clear(key) { if (key === undefined) this.items.clear(); else this.items.delete(key); }
}
