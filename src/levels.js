// Leveling math and storage. XP needed for the next level grows a little each level.
import { JsonFile } from './jsonfile.js';

/** XP needed to go from `level` to `level + 1`. */
export const xpToNext = (level) => 5 * level * level + 50 * level + 100;

/** Total XP needed to reach `level` from zero. */
export function totalXpFor(level) {
  let total = 0;
  for (let l = 0; l < level; l++) total += xpToNext(l);
  return total;
}

/** Level, plus XP into the current level and XP needed for the next, from a total. */
export function levelFromXp(xp) {
  let level = 0;
  let rest = xp;
  while (rest >= xpToNext(level)) {
    rest -= xpToNext(level);
    level++;
  }
  return { level, current: rest, needed: xpToNext(level) };
}

/** A small text progress bar, e.g. ▰▰▰▱▱▱▱▱▱▱ */
export function progressBar(current, needed, width = 10) {
  const filled = Math.max(0, Math.min(width, Math.round((current / needed) * width)));
  return '▰'.repeat(filled) + '▱'.repeat(width - filled);
}

export class LevelStore {
  constructor(path, { min = 15, max = 25, cooldownSeconds = 60 } = {}) {
    this.file = new JsonFile(path, {});
    this.min = min;
    this.max = max;
    this.cooldownMs = cooldownSeconds * 1000;
    this.dirty = false;
  }

  get(guildId, userId) {
    return this.file.data[guildId]?.[userId] ?? { xp: 0, last: 0 };
  }

  /**
   * Gives XP for a message, at most once per cooldown. Returns null when on cooldown,
   * otherwise { gained, level, leveledUp }.
   */
  award(guildId, userId, now = Date.now(), rand = Math.random) {
    const guild = (this.file.data[guildId] ??= {});
    const entry = (guild[userId] ??= { xp: 0, last: null });
    if (entry.last !== null && entry.last !== 0 && now - entry.last < this.cooldownMs) return null;
    const before = levelFromXp(entry.xp).level;
    const gained = this.min + Math.floor(rand() * (this.max - this.min + 1));
    entry.xp += gained;
    entry.last = now;
    this.dirty = true;
    const level = levelFromXp(entry.xp).level;
    return { gained, level, leveledUp: level > before };
  }

  /** Members ranked by XP, highest first. */
  ranking(guildId) {
    return Object.entries(this.file.data[guildId] ?? {})
      .map(([userId, e]) => ({ userId, xp: e.xp }))
      .sort((a, b) => b.xp - a.xp);
  }

  /** Writes to disk only when something changed (called on a timer, not every message). */
  flush() {
    if (!this.dirty) return;
    this.file.save();
    this.dirty = false;
  }
}

/** Highest reward a member has earned at `level`, e.g. [{level: 5, role: 'Trusted'}]. */
export function rewardsFor(level, rewards = []) {
  return rewards.filter((r) => level >= r.level);
}
