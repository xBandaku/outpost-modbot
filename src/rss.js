// RSS / Atom feeds: a small tolerant parser (no extra packages) and a safe fetcher.
// The fetcher sends ETag / If-Modified-Since so unchanged feeds cost a 304, caps size and time,
// and refuses addresses inside the VPS network (localhost, private ranges), since the bot runs next
// to Outpost itself and must not become a way to poke at internal services.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
export const decodeEntities = (s) => String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') {
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  }
  return ENTITIES[e.toLowerCase()] ?? m;
});

const cdata = (s) => String(s ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');

/** A title: XML-decoded (twice for type="html" titles), simple inline tags dropped, other text kept. */
export function titleText(raw) {
  if (raw == null) return '';
  const isCdata = /^\s*<!\[CDATA\[/.test(raw);
  let t = isCdata ? cdata(raw) : decodeEntities(raw);
  if (/&(#x?[0-9a-f]+|[a-z]+);/i.test(t)) t = decodeEntities(t);
  return t.replace(/<\/?(b|i|u|em|strong|span|a|code|small|sup|sub|font)\b[^>]*>/gi, '').replace(/\s+/g, ' ').trim();
}

/** Turns an HTML snippet into plain text: no tags, entities decoded, whitespace squashed. */
export function htmlToText(html) {
  return decodeEntities(cdata(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/p>|<\/li>|<\/h\d>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t\r\f\v]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

function tag(block, names) {
  for (const name of names) {
    const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i');
    const m = block.match(re);
    if (m) return cdata(m[1]).trim();
  }
  return null;
}
function rawTag(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1].trim() : null;
}
function attr(block, tagName, attrName, where = () => true) {
  const re = new RegExp(`<${tagName}\\b([^>]*)/?>`, 'gi');
  for (const m of block.matchAll(re)) {
    const attrs = Object.fromEntries([...m[1].matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)].map((a) => [a[1].toLowerCase(), decodeEntities(a[3] ?? a[4])]));
    if (attrs[attrName] && where(attrs)) return attrs[attrName];
  }
  return null;
}

/**
 * Parses RSS 2.0, RSS 1.0 (RDF) or Atom. Returns { title, link, items: [{ id, title, link, date, summary, image }] }
 * with items newest first as the feed lists them. Throws if it isn't a feed.
 */
export function parseFeed(xml) {
  const text = String(xml ?? '');
  const isAtom = /<feed[\s>]/i.test(text) && /<entry[\s>]/i.test(text) || /<feed[^>]+2005\/Atom/i.test(text);
  if (!isAtom && !/<(rss|rdf:RDF|channel)[\s>]/i.test(text)) throw new Error("that address isn't an RSS or Atom feed");
  const blocks = [...text.matchAll(isAtom ? /<entry[\s>][\s\S]*?<\/entry>/gi : /<item[\s>][\s\S]*?<\/item>/gi)].map((m) => m[0]);
  const head = text.slice(0, text.search(isAtom ? /<entry[\s>]/i : /<item[\s>]/i) >>> 0 || text.length);
  const feedTitle = titleText(rawTag(head, 'title')) || null;
  const feedLink = isAtom ? attr(head, 'link', 'href', (a) => !a.rel || a.rel === 'alternate') : tag(head, ['link']);
  const items = blocks.map((b) => {
    const link = isAtom
      ? attr(b, 'link', 'href', (a) => !a.rel || a.rel === 'alternate') ?? attr(b, 'link', 'href')
      : (tag(b, ['link']) || attr(b, 'link', 'href') || (/ispermalink\s*=\s*["']?false/i.test(b) ? null : tag(b, ['guid'])));
    const id = tag(b, isAtom ? ['id'] : ['guid']) || link || tag(b, ['title']);
    const dateText = tag(b, ['pubDate', 'published', 'updated', 'dc:date']);
    const date = dateText ? Date.parse(dateText) : NaN;
    const rawSummary = tag(b, ['description', 'summary', 'content:encoded', 'content']) ?? '';
    const image = attr(b, 'media:thumbnail', 'url') ?? attr(b, 'media:content', 'url', (a) => !a.medium || a.medium === 'image')
      ?? attr(b, 'enclosure', 'url', (a) => /^image\//.test(a.type ?? '')) ?? cdata(decodeEntities(rawSummary)).match(/<img[^>]+src=["']([^"']+)/i)?.[1] ?? null;
    return {
      id: decodeEntities(id ?? '').trim(), title: titleText(rawTag(b, 'title')) || '(untitled)',
      link: link ? decodeEntities(link).trim() : null, date: Number.isFinite(date) ? date : null,
      summary: htmlToText(decodeEntities(rawSummary).includes('<') ? decodeEntities(rawSummary) : rawSummary), image: image && /^https?:/i.test(image) ? image : null,
    };
  }).filter((i) => i.id);
  return { title: feedTitle, link: feedLink ? decodeEntities(feedLink).trim() : null, items };
}

/** True for loopback, private, link-local, CGNAT and other non-public addresses. */
export function isPrivateAddress(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  // IPv4 inside IPv6 (mapped ::ffff:, compatible ::, NAT64 64:ff9b::), dotted or in the hex form Node
  // normalises URLs to ([::ffff:127.0.0.1] becomes ::ffff:7f00:1): judge the IPv4 address inside.
  const embedded = /^(?:::ffff:|::|64:ff9b::)(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(v6);
  if (embedded) {
    if (embedded[1]) return isPrivateAddress(embedded[1]);
    const hi = Number.parseInt(embedded[2], 16); const lo = Number.parseInt(embedded[3], 16);
    return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return v6 === '::' || v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80') || v6.startsWith('ff');
}

/** Rejects URLs the bot shouldn't fetch. Returns an error string or null. */
export async function checkUrl(url, { resolve = (h) => lookup(h, { all: true }), blockedHosts = [], blockedAddresses = [] } = {}) {
  let u;
  try { u = new URL(url); } catch { return "that isn't a valid link"; }
  if (!/^https?:$/.test(u.protocol)) return 'only http:// and https:// links work';
  if (u.username || u.password) return "links with a password in them aren't allowed";
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) return "that address is on the bot's own network";
  if (blockedHosts.map((h) => h.toLowerCase()).includes(host)) return "that address is on the bot's own network";
  const addrs = isIP(host) ? [{ address: host }] : await resolve(host).catch(() => null);
  if (!addrs?.length) return "that site couldn't be found";
  if (addrs.some((a) => isPrivateAddress(a.address) || blockedAddresses.includes(a.address))) return "that address is on the bot's own network";
  return null;
}

/**
 * Conditional GET for a feed. Follows up to 3 redirects, checking each hop. Returns
 * { status: 304 } or { status: 200, body, etag, lastModified, url }.
 */
export async function fetchFeed(url, { etag, lastModified, fetchFn = fetch, timeoutMs = 15000, maxBytes = 2_000_000, check = checkUrl } = {}) {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    const bad = await check(current);
    if (bad) throw new Error(bad);
    const headers = { 'user-agent': 'OutpostHeadBot/1.1 RSS (+https://outpost.unknowngamer.dev)', accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5' };
    if (etag) headers['if-none-match'] = etag;
    if (lastModified) headers['if-modified-since'] = lastModified;
    const res = await fetchFn(current, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const next = res.headers.get('location');
      if (!next) throw new Error(`HTTP ${res.status} without a location`);
      current = new URL(next, current).href;
      continue;
    }
    if (res.status === 304) return { status: 304, url: current };
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > maxBytes) throw new Error('feed is too big');
    const body = await readCapped(res, maxBytes);
    return { status: 200, body, etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified'), url: current };
  }
  throw new Error('too many redirects');
}

async function readCapped(res, maxBytes) {
  if (!res.body?.getReader) return res.text();
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) { await reader.cancel().catch(() => {}); throw new Error('feed is too big'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
