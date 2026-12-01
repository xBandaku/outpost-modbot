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

/** Matches whole words only, so "class" doesn't trip a filter for "ass". */
export function findBannedWord(content, words) {
  const text = content.toLowerCase();
  for (const word of words) {
    const escaped = word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, 'i').test(text)) return word;
  }
  return null;
}

/**
 * Runs every content rule on one message.
 * Returns { rule, detail, timeout } for the first rule broken, or null.
 * `timeout` is true for rules that should also time the sender out (spam).
 */
export function checkMessage(message, settings, tracker) {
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
