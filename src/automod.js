// Automod rules. Pure functions with no Outpost connection, so they can be tested offline.

const INVITE_RE =
  /\b(?:https?:\/\/)?(?:www\.)?((?:discord(?:app)?\.com\/invite|discord\.gg|fluxer\.gg|fluxer\.app\/invite|[a-z0-9.-]+\/invite)\/[a-z0-9-]+)/gi;

/** Tracks recent messages per user to detect flooding and repeated messages. */
export class SpamTracker {
  constructor({ maxMessages, perSeconds, duplicateLimit }) {
    this.maxMessages = maxMessages;
    this.windowMs = perSeconds * 1000;
    this.duplicateLimit = duplicateLimit;
    this.history = new Map(); // userId -> [{ at, content }]
  }

  /** Records a message and returns 'flood', 'duplicate' or null. */
  record(userId, content, now = Date.now()) {
    const recent = (this.history.get(userId) ?? []).filter((m) => now - m.at < this.windowMs);
    recent.push({ at: now, content: normalize(content) });
    this.history.set(userId, recent);

    if (recent.length > this.maxMessages) return 'flood';
    const same = recent.filter((m) => m.content && m.content === recent.at(-1).content).length;
    if (same >= this.duplicateLimit) return 'duplicate';
    return null;
  }

  reset(userId) {
    this.history.delete(userId);
  }

  /** Drops users with no recent messages so memory stays small. */
  sweep(now = Date.now()) {
    for (const [id, msgs] of this.history) {
      if (!msgs.some((m) => now - m.at < this.windowMs)) this.history.delete(id);
    }
  }
}

function normalize(text) {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function findInvite(content, allowedHosts = []) {
  for (const match of content.matchAll(INVITE_RE)) {
    const link = match[1].toLowerCase();
    if (!allowedHosts.some((host) => link.startsWith(host.toLowerCase()))) return match[0];
  }
  return null;
}

export function countMentions(message) {
  const users = new Set((message.mentions ?? []).map((u) => u.id));
  return users.size + (message.mentionRoles?.length ?? 0) + (message.mentionEveryone ? 1 : 0);
}

export function isMostlyCaps(content, percent, minLength) {
  const letters = content.replace(/[^a-zA-Z]/g, '');
  if (letters.length < minLength) return false;
  const upper = letters.replace(/[^A-Z]/g, '').length;
  return (upper / letters.length) * 100 >= percent;
}

// Look-alike letters people use to dodge filters: Cyrillic/Greek lookalikes and common leetspeak.
const LOOKALIKES = {
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ь: 'b',
  α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x',
  օ: 'o', ս: 'u', հ: 'h', ԁ: 'd', ɡ: 'g', ӏ: 'l', // Armenian / other lookalikes
  0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', // not "!" or "|": they're usually punctuation ("SCAM!")
};

/**
 * Folds text to plain lowercase a-z: fancy fonts (𝓫𝓪𝓭, ｂａｄ) and accents (bàd) via NFKD,
 * then look-alike letters and leetspeak. Everything else is kept, so word boundaries survive.
 */
export function foldText(text) {
  return [...String(text).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()]
    .map((ch) => LOOKALIKES[ch] ?? ch)
    .join('');
}

const SPACED_MIN_LENGTH = 4; // "b a d" style matching only for longer words, to avoid false hits

function bannedWordPattern(word) {
  const letters = [...foldText(word).replace(/[^a-z0-9]/g, '')];
  if (!letters.length) return null;
  // Each letter may repeat ("baaad"); longer words may also have spaces/dots between letters ("b.a.d.w.o.r.d").
  const gap = letters.length >= SPACED_MIN_LENGTH ? '[^a-z0-9]*' : '';
  return new RegExp(`(^|[^a-z0-9])${letters.map((c) => `${c}+`).join(gap)}($|[^a-z0-9])`);
}

/**
 * Matches whole words only, so "class" doesn't trip a filter for "ass".
 * Also sees through fancy fonts, look-alike letters, leetspeak, stretched letters and (for longer words) spacing.
 */
export function findBannedWord(content, words) {
  if (!words?.length) return null;
  const text = foldText(content);
  for (const word of words) {
    if (bannedWordPattern(word)?.test(text)) return word;
  }
  return null;
}

/**
 * Runs every content rule on one message.
 * Returns { rule, detail, timeout } for the first rule broken, or null.
 * `timeout` is true for rules that should also time the sender out (spam).
 */
export function checkMessage(message, settings, tracker, linkScanner = null) {
  const content = message.content ?? '';

  const spam = tracker?.record(message.author.id, content);
  if (spam === 'flood') {
    return { rule: 'Spam', detail: `More than ${settings.spam.maxMessages} messages in ${settings.spam.perSeconds}s`, timeout: true };
  }
  if (spam === 'duplicate') {
    return { rule: 'Spam', detail: `Same message sent ${settings.spam.duplicateLimit} times`, timeout: true };
  }

  const mentions = countMentions(message);
  if (mentions > settings.maxMentions) {
    return { rule: 'Mass mention', detail: `${mentions} mentions (limit ${settings.maxMentions})`, timeout: true };
  }

  // Members can't actually ping everyone, so trying to is almost always a spam bot or a troll.
  if (settings.antiEveryone !== false && /@(everyone|here)\b/i.test(content)) {
    return { rule: 'Mass ping attempt', detail: 'tried to ping @everyone / @here', timeout: false };
  }

  const lines = content.split('\n').length;
  if (settings.maxLines > 0 && lines > settings.maxLines) {
    return { rule: 'Too many lines', detail: `${lines} lines (limit ${settings.maxLines})`, timeout: false };
  }

  const scam = linkScanner?.scan(content);
  if (scam) return { rule: 'Scam link', detail: `${scam.host}: ${scam.why}`, timeout: settings.linkScan?.timeout !== false };

  if (settings.blockInvites) {
    const invite = findInvite(content, settings.allowedInviteHosts);
    if (invite) return { rule: 'Invite link', detail: invite, timeout: false };
  }

  const word = findBannedWord(content, settings.bannedWords);
  if (word) return { rule: 'Banned word', detail: `"${word}"`, timeout: false };

  if (isMostlyCaps(content, settings.capsPercent, settings.capsMinLength)) {
    return { rule: 'Excessive caps', detail: `${settings.capsPercent}%+ capital letters`, timeout: false };
  }

  return null;
}

/** Parses "10m", "2h", "1d", "30s" into milliseconds. Returns null if invalid. */
export function parseDuration(text) {
  const match = /^(\d+)\s*(s|m|h|d)$/i.exec(text ?? '');
  if (!match) return null;
  const unit = { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3 }[match[2].toLowerCase()];
  const ms = Number(match[1]) * unit;
  return ms > 0 ? ms : null;
}

export function formatDuration(ms) {
  const units = [['d', 86400e3], ['h', 3600e3], ['m', 60e3], ['s', 1e3]];
  for (const [label, size] of units) {
    if (ms % size === 0 && ms >= size) return `${ms / size}${label}`;
  }
  return `${Math.round(ms / 1000)}s`;
}

/**
 * A time left/ago in readable parts ("6d 23h", "2h 5m", "45s"). formatDuration is for durations people
 * typed (exact units); for leftovers like 604,123 s it printed "604123s".
 */
export function formatRemaining(ms) {
  let s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const parts = [];
  for (const [label, size] of [['d', 86400], ['h', 3600], ['m', 60]]) {
    if (s >= size) { parts.push(`${Math.floor(s / size)}${label}`); s %= size; }
  }
  return parts.slice(0, 2).join(' ');
}
