// Small security helpers for the dashboard: signed cookies, sessions, rate limits, form parsing.
import { createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto';

export const b64url = (buf) => Buffer.from(buf).toString('base64url');
export const randomId = (n = 32) => b64url(randomBytes(n));

export function pkcePair() {
  const verifier = randomId(48);
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

export function sign(value, secret) {
  return `${value}.${createHmac('sha256', secret).update(value).digest('base64url')}`;
}
export function unsign(signed, secret) {
  if (typeof signed !== 'string') return null;
  const i = signed.lastIndexOf('.');
  if (i < 1) return null;
  const value = signed.slice(0, i);
  const a = Buffer.from(sign(value, secret));
  const b = Buffer.from(signed);
  return a.length === b.length && timingSafeEqual(a, b) ? value : null;
}
export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? '')); const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* bad cookie */ } }
  }
  return out;
}
export function cookie(name, value, { maxAge, secure = true, path = '/' } = {}) {
  return [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, 'HttpOnly', 'SameSite=Lax', secure ? 'Secure' : null, maxAge != null ? `Max-Age=${maxAge}` : null].filter(Boolean).join('; ');
}

/** Sliding-window limiter: allow(key) -> true while fewer than `max` hits in the last `windowMs`. */
export class Limiter {
  constructor({ max, windowMs, now = Date.now }) { this.max = max; this.windowMs = windowMs; this.now = now; this.hits = new Map(); }
  allow(key) {
    const t = this.now();
    const list = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (list.length >= this.max) { this.hits.set(key, list); return false; }
    list.push(t);
    this.hits.set(key, list);
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (!v.some((x) => t - x < this.windowMs)) this.hits.delete(k);
    return true;
  }
}

/** Server-side sessions; the cookie only holds a signed random id. */
export class Sessions {
  constructor({ ttlMs = 12 * 3600e3, idleMs = 3 * 3600e3, max = 2000, now = Date.now } = {}) { Object.assign(this, { ttlMs, idleMs, max, now }); this.map = new Map(); }
  create(data) {
    if (this.map.size >= this.max) this.sweep(true);
    const id = randomId();
    this.map.set(id, { ...data, id, csrf: randomId(24), created: this.now(), seen: this.now() });
    return this.map.get(id);
  }
  get(id) {
    const s = id && this.map.get(id);
    if (!s) return null;
    const t = this.now();
    if (t - s.created > this.ttlMs || t - s.seen > this.idleMs) { this.map.delete(id); return null; }
    s.seen = t;
    return s;
  }
  destroy(id) { this.map.delete(id); }
  sweep(force = false) {
    const t = this.now();
    for (const [id, s] of this.map) if (t - s.created > this.ttlMs || t - s.seen > this.idleMs) this.map.delete(id);
    if (force && this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
  }
}

export function readForm(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    if (!/^application\/x-www-form-urlencoded/i.test(req.headers['content-type'] ?? '')) { resolve(new URLSearchParams()); req.resume(); return; }
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('form too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });
}
