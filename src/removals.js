// Tells a voluntary leave apart from a kick or ban, so the goodbye message can skip removals.

const FLUXER_EPOCH = 1420070400000n; // Fluxer snowflakes use the same epoch as Discord (2015-01-01).
export const AUDIT_KICK = 20;
export const AUDIT_BAN = 22;

/** Creation time (ms) encoded in a Fluxer snowflake ID. */
export function snowflakeTime(id) {
  return Number((BigInt(id) >> 22n) + FLUXER_EPOCH);
}

/** Remembers users who were just kicked or banned, for a short time. */
export class RecentRemovals {
  constructor(ttlMs = 60_000) {
    this.ttlMs = ttlMs;
    this.until = new Map(); // userId -> expiry time
  }

  mark(userId, now = Date.now()) {
    this.until.set(userId, now + this.ttlMs);
  }

  /** True if the user was marked recently. Consumes the mark. */
  take(userId, now = Date.now()) {
    const expiry = this.until.get(userId);
    this.until.delete(userId);
    return expiry !== undefined && expiry > now;
  }

  sweep(now = Date.now()) {
    for (const [id, expiry] of this.until) if (expiry <= now) this.until.delete(id);
  }
}

/**
 * True if the activity log has a kick or ban of `userId` from the last `windowMs`.
 * Checking the time matters: an old kick shouldn't hide the goodbye when someone who
 * rejoined later leaves on their own.
 */
export function auditShowsRemoval(entries, userId, now = Date.now(), windowMs = 30_000) {
  return entries.some(
    (e) =>
      e.targetId === userId &&
      (e.actionType === AUDIT_KICK || e.actionType === AUDIT_BAN) &&
      now - snowflakeTime(e.id) <= windowMs,
  );
}
