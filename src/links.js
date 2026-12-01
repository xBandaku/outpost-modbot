// Link scanning: catches phishing and scam links before anyone clicks them.
// 1) A blocklist of known scam domains (a community-maintained list, refreshed every 12h, plus your own).
// 2) Offline checks that catch new scams no list has yet: lookalikes of real sites (dlscord-nitro.com),
//    disguised (punycode) domains, and links straight to an IP address.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

// http(s) links, plus bare "something.tld/..." and www. links people paste without a scheme.
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()"']+|\b(?:[a-z0-9-]+\.)+[a-z]{2,24}\/[^\s<>()"']*/gi;

/** Every distinct hostname linked in the text, lowercased, without "www.". */
export function extractHosts(text) {
  const hosts = new Set();
  for (const m of (text ?? '').matchAll(URL_RE)) {
    let raw = m[0];
    if (!/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
    try {
      const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
      if (host.includes('.')) hosts.add(host);
    } catch { /* not a real URL */ }
  }
  return [...hosts];
}

/** host and every parent domain: a.b.example.com → [a.b.example.com, b.example.com, example.com] */
const withParents = (host) => host.split('.').map((_, i, parts) => parts.slice(i).join('.')).slice(0, -1);

export function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

// Real sites scammers imitate, and the domains that really belong to them.
export const DEFAULT_BRANDS = {
  discord: ['discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.media', 'discordstatus.com', 'discord.new', 'discord.gift'],
  steamcommunity: ['steamcommunity.com'],
  steampowered: ['steampowered.com'],
};
const BAIT = /nitro|gift|free|airdrop|claim|promo|reward|drop|giveaway|verify|login|auth/i;

export class LinkScanner {
  /**
   * blocked: domains to treat as scams. allowed: domains never flagged.
   * brands: { word: [real domains] } for lookalike detection.
   */
  constructor({ blocked = [], allowed = [], brands = DEFAULT_BRANDS } = {}) {
    this.list = new Set();
    this.extra = new Set(blocked.map((d) => d.toLowerCase()));
    this.allowed = new Set(allowed.map((d) => d.toLowerCase()));
    this.brands = brands;
    this.official = new Set(Object.values(brands).flat());
  }

  setList(domains) {
    this.list = new Set(domains.map((d) => String(d).toLowerCase().trim()).filter(Boolean));
  }

  get size() { return this.list.size + this.extra.size; }

  /** Why this host looks like a scam, or null. */
  checkHost(host) {
    const chain = withParents(host);
    if (chain.some((d) => this.allowed.has(d) || this.official.has(d))) return null;
    const listed = chain.find((d) => this.list.has(d) || this.extra.has(d));
    if (listed) return `known scam domain (${listed})`;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return 'link straight to an IP address';
    if (host.split('.').some((l) => l.startsWith('xn--'))) return 'disguised (punycode) domain';

    // Lookalikes. A misspelled brand (dlscord, steamcommunlty) is always a scam sign. The brand spelled right
    // inside a bigger name (discordbotlist) is common on real sites, so it only counts next to bait words.
    const words = host.split('.').slice(0, -1).flatMap((l) => l.split('-')).filter((w) => w.length >= 4);
    const bait = BAIT.test(host);
    for (const [brand, real] of Object.entries(this.brands)) {
      const limit = brand.length >= 8 ? 2 : 1;
      const typo = words.find((w) => w !== brand && Math.abs(w.length - brand.length) <= limit && editDistance(w, brand) <= limit);
      if (typo) return `pretends to be ${real[0]} ("${typo}")`;
      const named = words.find((w) => w === brand || w.includes(brand));
      if (named && bait) return `pretends to be ${real[0]} with a bait word ("${host}")`;
    }
    return null;
  }

  /** First suspicious link in the text as { host, why }, or null. */
  scan(text) {
    for (const host of extractHosts(text)) {
      const why = this.checkHost(host);
      if (why) return { host, why };
    }
    return null;
  }
}

/** Loads the cached list, refreshes it from `url` when stale, and keeps refreshing. Never throws. */
export async function keepListFresh(scanner, { url, cachePath, maxAgeHours = 12, fetchImpl = globalThis.fetch, log = console } = {}) {
  let fetchedAt = 0;
  if (existsSync(cachePath)) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
      scanner.setList(cached.domains ?? []);
      fetchedAt = cached.fetchedAt ?? 0;
    } catch (err) {
      log.warn(`[links] cache unreadable: ${err.message}`);
    }
  }
  async function refresh() {
    if (!url) return;
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(30e3) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const domains = Array.isArray(body) ? body : body.domains;
      if (!Array.isArray(domains) || domains.length < 100) throw new Error('list looks wrong; keeping the old one');
      scanner.setList(domains);
      mkdirSync(dirname(cachePath), { recursive: true });
      writeFileSync(`${cachePath}.tmp`, JSON.stringify({ fetchedAt: Date.now(), domains }));
      renameSync(`${cachePath}.tmp`, cachePath);
      log.log(`[links] scam list updated: ${domains.length} domains`);
    } catch (err) {
      log.warn(`[links] couldn't update the scam list (${err.message}); using ${scanner.list.size} cached domains`);
    }
  }
  if (Date.now() - fetchedAt > maxAgeHours * 3600e3) await refresh();
  return setInterval(refresh, maxAgeHours * 3600e3).unref?.();
}
