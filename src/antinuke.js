// Anti-nuke counting: notices when one account does too many destructive things too fast.

/** Activity-log action types we watch, and the name used for them in config.json. */
export const NUKE_ACTIONS = { 12: 'channelDelete', 32: 'roleDelete', 20: 'kick', 22: 'ban' };

export const DEFAULT_LIMITS = {
  channelDelete: { count: 3, seconds: 30 },
  roleDelete: { count: 3, seconds: 30 },
  ban: { count: 5, seconds: 60 },
  kick: { count: 5, seconds: 60 },
};

export class NukeTracker {
  constructor(limits = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.events = new Map(); // "actorId:kind" -> timestamps
    this.tripped = new Map(); // actorId -> time, so one burst triggers only once
  }

  /** Records one action. Returns { kind, count, seconds } the first time an actor goes over a limit, else null. */
  record(actorId, kind, now = Date.now()) {
    const limit = this.limits[kind];
    if (!limit) return null;
    const key = `${actorId}:${kind}`;
    const windowMs = limit.seconds * 1000;
    const times = (this.events.get(key) ?? []).filter((t) => now - t < windowMs);
    times.push(now);
    this.events.set(key, times);
    if (times.length < limit.count) return null;
    const last = this.tripped.get(actorId);
    if (last && now - last < 5 * 60e3) return null; // already handled in the last 5 minutes
    this.tripped.set(actorId, now);
    return { kind, count: times.length, seconds: limit.seconds };
  }
}

/** Permissions that make a role dangerous in the wrong hands. */
export const DANGEROUS_PERMS = ['Administrator', 'ManageGuild', 'ManageChannels', 'ManageRoles', 'BanMembers', 'KickMembers', 'ManageWebhooks'];
