// Formatting rules shared by every log: plain-English labels, no raw IDs or empty values.

export const KIND_COLORS = {
  create: 0x2ecc71, // green: something added
  update: 0xf1c40f, // amber: something changed
  delete: 0xe74c3c, // red: something removed
  info: 0x5865f2, // blue: neutral events (joins, voice)
  mod: 0xe67e22, // orange: moderator actions
  danger: 0x992d22, // dark red: bans, raids
  automod: 0x9b59b6, // purple: automod and AI
  message: 0x95a5a6, // grey: message edits and deletes
};

/** "SendMessages" → "Send messages" */
export function humanize(name) {
  return String(name).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
    .replace(/(?<=\s)\w/g, (c) => c.toLowerCase());
}

const LABELS = {
  name: 'Name', topic: 'Topic', nick: 'Nickname', color: 'Color', hoist: 'Shown separately',
  mentionable: 'Mentionable', max_uses: 'Max uses', max_age: 'Expires after', temporary: 'Temporary',
  code: 'Code', communication_disabled_until: 'Timed out until', nsfw: 'Mature content',
  rate_limit_per_user: 'Slowmode', description: 'Description', vanity_url_code: 'Vanity link',
};

// IDs that point at something real: shown as clickable mentions/links instead of numbers.
const LINKED = {
  parent_id: ['Category', (v) => `<#${v}>`],
  channel_id: ['Channel', (v) => `<#${v}>`],
  inviter_id: ['Invited by', (v) => `<@${v}>`],
  creator_id: ['Created by', (v) => `<@${v}>`],
  user_id: ['User', (v) => `<@${v}>`],
  role_id: ['Role', (v) => `<@&${v}>`],
};

// Fields that are only internal bookkeeping or rarely meaningful to a moderator.
const HIDDEN = new Set([
  'id', 'type', 'guild_id', 'emoji_id', 'position',
  'user_limit', 'bitrate', 'rtc_region', 'rtc_p2p', 'voice_connection_limit', 'content_warning_level',
  'content_warning_text', 'banner_width', 'banner_height', 'splash_width', 'splash_height', 'flags',
  'hoist_position', 'unicode_emoji', 'icon', 'permissions_new',
]);

const isEmpty = (v) => v === null || v === undefined || v === '' || v === 'null';

function showValue(key, v) {
  if (isEmpty(v)) return '*none*';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (key === 'color') return Number(v) ? `#${Number(v).toString(16).padStart(6, '0')}` : 'Default';
  if (key === 'max_uses') return Number(v) === 0 ? 'Unlimited' : String(v);
  if (key === 'max_age') return Number(v) === 0 ? 'Never' : `${Math.round(Number(v) / 3600)}h`;
  if (key === 'rate_limit_per_user') return Number(v) === 0 ? 'Off' : `${v}s`;
  if (Array.isArray(v)) return v.map((x) => x?.name ?? x).join(', ');
  if (typeof v === 'object') return v.name ?? JSON.stringify(v);
  return `\`${String(v).slice(0, 80)}\``;
}

/** Names of permission bits turned on and off between two bitfield strings. */
export function permissionDiff(oldValue, newValue, flags) {
  const a = BigInt(isEmpty(oldValue) ? 0 : oldValue);
  const b = BigInt(isEmpty(newValue) ? 0 : newValue);
  const added = [];
  const removed = [];
  for (const [name, bit] of Object.entries(flags)) {
    if (typeof bit !== 'bigint' || bit === 0n) continue;
    if (!(a & bit) && b & bit) added.push(humanize(name));
    if (a & bit && !(b & bit)) removed.push(humanize(name));
  }
  return { added, removed };
}

/** A role value from a member role change: {id, name} objects become role mentions. */
function roleList(v) {
  const items = Array.isArray(v) ? v : [v];
  return items.map((r) => (r && typeof r === 'object' ? (r.id ? `<@&${r.id}>` : r.name) : String(r))).join(', ');
}

/**
 * Readable bullet lines for an activity log entry's changes.
 * `mode` is 'create' (show new values), 'delete' (show old values) or 'update' (show old → new).
 * `links.targetId` skips IDs that just repeat the target; `links.inviteBase` turns invite codes into links.
 */
export function formatChanges(changes, flags, mode = 'update', links = {}) {
  const lines = [];
  for (const c of changes ?? []) {
    if (HIDDEN.has(c.key)) continue;
    const { key, oldValue: o, newValue: n } = c;

    if (LINKED[key]) {
      const [label, mention] = LINKED[key];
      const value = mode === 'delete' ? o : n;
      if (value === links.targetId) continue; // already the card's subject
      if (mode === 'update' && !isEmpty(o) && !isEmpty(n) && o !== n) lines.push(`• **${label}:** ${mention(o)} → ${mention(n)}`);
      else if (!isEmpty(value)) lines.push(`• **${label}:** ${mention(value)}`);
      continue;
    }
    if (key === 'code' && links.inviteBase) {
      const code = isEmpty(n) ? o : n;
      if (!isEmpty(code)) lines.push(`• **Invite:** [${code}](${links.inviteBase}/${code})`);
      continue;
    }

    if (/^(permissions|allow|deny)$/.test(key)) {
      const { added, removed } = permissionDiff(o, n, flags);
      const verb = key === 'deny' ? ['❌ Denied', '↩️ No longer denied'] : key === 'allow' ? ['✅ Allowed', '↩️ No longer allowed'] : ['✅ Gained', '❌ Lost'];
      if (added.length) lines.push(`${verb[0]}: ${added.join(', ')}`);
      if (removed.length) lines.push(`${verb[1]}: ${removed.join(', ')}`);
      continue;
    }
    if (key === '$add' || key === '$remove') {
      lines.push(`${key === '$add' ? '➕ Added role' : '➖ Removed role'}: ${roleList(n ?? o)}`);
      continue;
    }
    if (/_hash$/.test(key)) {
      lines.push(`🖼️ ${humanize(key.replace(/_hash$/, ''))} ${isEmpty(n) ? 'removed' : isEmpty(o) ? 'set' : 'changed'}`);
      continue;
    }
    const label = LABELS[key] ?? humanize(key);
    if (mode === 'create') {
      if (isEmpty(n) || n === false || n === 0) continue; // defaults aren't worth showing
      lines.push(`• **${label}:** ${showValue(key, n)}`);
    } else if (mode === 'delete') {
      if (!isEmpty(o)) lines.push(`• **${label}:** ${showValue(key, o)}`);
    } else {
      const before = showValue(key, o);
      const after = showValue(key, n);
      if (before !== after) lines.push(`• **${label}:** ${before} → ${after}`);
    }
  }
  return lines;
}

/** Quotes text for a log, keeping line breaks and trimming very long messages. */
export function quote(text, max = 900) {
  if (!text) return '> *(no text)*';
  const t = text.length > max ? `${text.slice(0, max)}…` : text;
  return t.split('\n').map((l) => `> ${l}`).join('\n');
}
