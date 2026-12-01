// Lockdown math: which permission bits to deny for @everyone, and how to restore them afterwards.

/** Adds `bits` to deny and removes them from allow. Works on BigInt bitfields. */
export function lockBits(allow, deny, bits) {
  return { allow: allow & ~bits, deny: deny | bits };
}

/** Parses `!slowmode` input: "10s", "5m", "1h", "off" or a bare number of seconds. Returns seconds or null. */
export function parseSlowmode(text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (t === 'off' || t === '0') return 0;
  const m = /^(\d+)\s*(s|m|h)?$/.exec(t);
  if (!m) return null;
  const secs = Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2] ?? 's'];
  return secs <= 21600 ? secs : null; // 6 hours is the usual maximum
}

/** Reads a channel name or #mention from command args. */
export function channelArg(arg) {
  const m = /^<#(\d+)>$/.exec(arg ?? '');
  return m ? m[1] : null;
}
