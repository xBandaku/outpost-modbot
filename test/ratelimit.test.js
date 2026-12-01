import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { REST } from '@fluxerjs/rest';
import { RateLimitQueue, TtlCache, isRateLimit, isTransient } from '../src/ratelimit.js';

/** A fake clock: sleep() moves time forward instead of waiting. */
function fakeClock() {
  const c = { t: 1_000_000, slept: [] };
  c.now = () => c.t;
  c.sleep = async (ms) => { c.slept.push(ms); c.t += ms; };
  return c;
}
const rl = (retryAfter, global = false) => Object.assign(new Error('Rate limited'), { name: 'RateLimitError', statusCode: 429, retryAfter, global });

test('ratelimit: a 429 on a POST is retried after retry_after plus jitter, then succeeds', async () => {
  const c = fakeClock();
  const q = new RateLimitQueue({ now: c.now, sleep: c.sleep, random: () => 0.5, jitterMs: 100, log: () => {} });
  let calls = 0;
  const out = await q.run('POST /channels/1/messages', 'POST', async () => { if (calls++ === 0) throw rl(1.5); return 'sent'; });
  assert.equal(out, 'sent');
  assert.equal(calls, 2);
  assert.ok(c.slept.includes(1550), `waited retry_after + jitter (${c.slept})`);
  assert.equal(q.stats().limited, 1);
  assert.equal(q.stats().retries, 1);
});

test('ratelimit: gives up after maxRetries 429s and rethrows', async () => {
  const c = fakeClock();
  const q = new RateLimitQueue({ now: c.now, sleep: c.sleep, maxRetries: 2, log: () => {} });
  let calls = 0;
  await assert.rejects(q.run('k', 'POST', async () => { calls++; throw rl(0.1); }), /Rate limited/);
  assert.equal(calls, 3);
  assert.equal(q.stats().failed, 1);
});

test('ratelimit: a global 429 pauses every bucket, not just the one that hit it', async () => {
  const c = fakeClock();
  const q = new RateLimitQueue({ now: c.now, sleep: c.sleep, jitterMs: 0, log: () => {} });
  let first = true;
  await q.run('a', 'POST', async () => { if (first) { first = false; throw rl(2, true); } return 1; });
  const before = c.t;
  q.globalUntil = c.t + 500; // still blocked
  await q.run('b', 'GET', async () => 2);
  assert.ok(c.t - before >= 500, 'other bucket waited for the global block');
  assert.equal(q.stats().globalLimited, 1);
});

test('ratelimit: requests in one bucket run one at a time and in order; other buckets run alongside', async () => {
  const q = new RateLimitQueue({ log: () => {} });
  const order = [];
  let active = 0;
  let maxActive = 0;
  const job = (key, n) => q.run(key, 'POST', async () => {
    active++; maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 5));
    order.push(`${key}${n}`); active--; return n;
  });
  const res = await Promise.all([job('a', 1), job('a', 2), job('a', 3)]);
  assert.deepEqual(res, [1, 2, 3]);
  assert.deepEqual(order, ['a1', 'a2', 'a3']);
  assert.equal(maxActive, 1, 'same bucket never overlaps');
  maxActive = 0;
  await Promise.all([job('x', 1), job('y', 1)]);
  assert.equal(maxActive, 2, 'different buckets overlap');
});

test('ratelimit: paces under the global per-second limit', async () => {
  const c = fakeClock();
  const q = new RateLimitQueue({ now: c.now, sleep: c.sleep, globalPerSecond: 5, log: () => {} });
  const start = c.t;
  for (let i = 0; i < 12; i++) await q.run(`k${i}`, 'GET', async () => i);
  assert.ok(c.t - start >= 2000, `12 requests at 5/s take at least 2 s (took ${c.t - start})`);
});

test('ratelimit: waits for an empty bucket (from response headers) before sending', async () => {
  const c = fakeClock();
  const q = new RateLimitQueue({ now: c.now, sleep: c.sleep, jitterMs: 0, log: () => {} });
  let wait = 750;
  await q.run('k', 'POST', async () => 'ok', () => { const w = wait; wait = 0; return w; });
  assert.ok(c.slept.includes(750));
});

test('ratelimit: 5xx and network errors are retried only for GET; never for POST', async () => {
  const c = fakeClock();
  const q = new RateLimitQueue({ now: c.now, sleep: c.sleep, log: () => {} });
  let n = 0;
  assert.equal(await q.run('g', 'GET', async () => { if (n++ < 2) throw Object.assign(new Error('bad gateway'), { statusCode: 502 }); return 'ok'; }), 'ok');
  let p = 0;
  await assert.rejects(q.run('p', 'POST', async () => { p++; throw Object.assign(new Error('bad gateway'), { statusCode: 502 }); }));
  assert.equal(p, 1, 'a POST that may have gone through is not repeated');
  await assert.rejects(q.run('g2', 'GET', async () => { throw Object.assign(new Error('nope'), { statusCode: 403 }); }), /nope/);
  assert.equal(isRateLimit({ statusCode: 429 }), true);
  assert.equal(isTransient({ statusCode: 404 }), false);
  assert.equal(isTransient(new Error('fetch failed')), true);
});

test('ratelimit: installed on the real Fluxer REST client, a 429 on a POST is retried using Fluxer headers', async () => {
  let posts = 0;
  const server = createServer((req, res) => {
    if (req.method === 'POST') {
      posts++;
      if (posts === 1) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1', 'X-RateLimit-Scope': 'user', 'X-RateLimit-Limit': '20', 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset-After': '0.05', 'X-RateLimit-Bucket': 'abc' });
        return res.end(JSON.stringify({ code: 'RATE_LIMITED', message: 'You are being rate limited.', global: false, retry_after: 0.05 }));
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-RateLimit-Limit': '20', 'X-RateLimit-Remaining': '19', 'X-RateLimit-Reset-After': '10', 'X-RateLimit-Bucket': 'abc' });
    res.end(JSON.stringify({ id: '1', ok: true }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const rest = new REST({ api: `http://127.0.0.1:${server.address().port}/api`, version: '1' }).setToken('t');
    // Without the queue, the library throws on the first 429 for a POST.
    await assert.rejects(rest.post('/channels/123456789012345678/messages', { body: { content: 'x' } }), (e) => e.name === 'RateLimitError');
    posts = 0;
    const q = new RateLimitQueue({ log: () => {} });
    assert.equal(q.install(rest), true);
    assert.equal(q.install(rest), false, 'installing twice is a no-op');
    const out = await rest.post('/channels/123456789012345678/messages', { body: { content: 'x' } });
    assert.deepEqual(out, { id: '1', ok: true });
    assert.equal(posts, 2);
    assert.equal(q.stats().limited, 1);
  } finally {
    server.close();
  }
});

test('ttl cache: shares one load between callers and expires', async () => {
  let t = 0;
  const cache = new TtlCache({ ttlMs: 1000, now: () => t });
  let loads = 0;
  const load = async () => ++loads;
  const [a, b] = await Promise.all([cache.get('k', load), cache.get('k', load)]);
  assert.equal(a, 1); assert.equal(b, 1); assert.equal(loads, 1);
  t = 1500;
  assert.equal(await cache.get('k', load), 2);
  await assert.rejects(cache.get('bad', async () => { throw new Error('x'); }));
  assert.equal(await cache.get('bad', async () => 'ok'), 'ok', 'failures are not cached');
});
