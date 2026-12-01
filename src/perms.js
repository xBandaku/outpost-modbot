// Works out what a member can do in a channel from role permissions and channel overrides
// (fluxerjs has no permissionsFor). Order: roles → @everyone override → role overrides → member override.
const bits = (v) => { try { return BigInt(v?.bitfield ?? v ?? 0); } catch { return 0n; } };

export function channelPermissions({ guildId, everyonePerms, memberRoles, memberId, overwrites, adminBit }) {
  let p = bits(everyonePerms);
  for (const r of memberRoles) p |= bits(r.permissions);
  if (adminBit && (p & adminBit)) return -1n; // Administrator: everything
  const e = overwrites.get(guildId);
  if (e) p = (p & ~bits(e.deny)) | bits(e.allow);
  let allow = 0n;
  let deny = 0n;
  for (const r of memberRoles) {
    if (r.id === guildId) continue;
    const o = overwrites.get(r.id);
    if (o) { allow |= bits(o.allow); deny |= bits(o.deny); }
  }
  p = (p & ~deny) | allow;
  const m = overwrites.get(memberId);
  if (m) p = (p & ~bits(m.deny)) | bits(m.allow);
  return p;
}

/** Names of the required permissions that are missing. */
export function missingPerms(p, needed, flags) {
  if (p === -1n) return [];
  return needed.filter((n) => flags[n] !== undefined && !(p & flags[n]));
}
