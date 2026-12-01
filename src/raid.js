// Raid detection and account-age checks for new joins.
import { snowflakeTime } from './removals.js';

/** Counts joins in a sliding window. Fires once per burst, then stays quiet for `cooldownMs`. */
export class JoinTracker {
  constructor({ joins, perSeconds, cooldownMinutes = 5 }) {
    this.limit = joins;
    this.windowMs = perSeconds * 1000;
    this.cooldownMs = cooldownMinutes * 60e3;
    this.times = [];
    this.quietUntil = 0;
  }

  /** Records a join. Returns the join count when a raid alert should fire, otherwise null. */
  record(now = Date.now()) {
    this.times = this.times.filter((t) => now - t < this.windowMs);
    this.times.push(now);
    if (this.times.length >= this.limit && now >= this.quietUntil) {
      this.quietUntil = now + this.cooldownMs;
      return this.times.length;
    }
    return null;
  }
}

/** Age of an account in days, from its Fluxer ID. */
export function accountAgeDays(userId, now = Date.now()) {
  return (now - snowflakeTime(userId)) / 86400e3;
}

export function formatAge(days) {
  if (days < 1 / 24) return `${Math.max(1, Math.round(days * 1440))} minutes`;
  if (days < 1) return `${Math.round(days * 24)} hours`;
  if (days < 60) return `${Math.floor(days)} days`;
  if (days < 730) return `${Math.floor(days / 30)} months`;
  return `${Math.floor(days / 365)} years`;
}
