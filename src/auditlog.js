// Turns Outpost activity log entries into plain-English log cards: who did what, and what changed.
import { ChannelType } from '@fluxerjs/core';
import { formatChanges, permissionDiff } from './logstyle.js';
import { snowflakeTime } from './removals.js';

export { permissionDiff };

// action type -> [icon, title, kind, sentence template]
// Templates: {actor} who did it, {target} what it was done to, {channel} where (permission overrides).
const ACTIONS = {
  1: ['⚙️', 'Server settings changed', 'update', '{actor} changed the server settings.'],
  10: ['➕', 'Channel created', 'create', '{actor} created {target}.'],
  11: ['✏️', 'Channel edited', 'update', '{actor} edited {target}.'],
  12: ['🗑️', 'Channel deleted', 'delete', '{actor} deleted a channel.'],
  13: ['🔐', 'Channel permissions added', 'create', '{actor} added permissions for {target} in {channel}.'],
  14: ['🔐', 'Channel permissions changed', 'update', '{actor} changed permissions for {target} in {channel}.'],
  15: ['🔐', 'Channel permissions removed', 'delete', '{actor} removed the permissions for {target} in {channel}.'],
  20: ['👢', 'Member kicked', 'delete', '{actor} kicked {target}.'],
  21: ['🧹', 'Members pruned', 'delete', '{actor} pruned inactive members.'],
  22: ['🔨', 'Member banned', 'delete', '{actor} banned {target}.'],
  23: ['✅', 'Member unbanned', 'create', '{actor} unbanned {target}.'],
  24: ['👤', 'Member updated', 'update', '{actor} updated {target}.'],
  25: ['🎭', 'Roles changed', 'update', '{actor} changed the roles of {target}.'],
  26: ['🔀', 'Moved in voice', 'update', '{actor} moved {target} to another voice channel.'],
  27: ['🔌', 'Disconnected from voice', 'delete', '{actor} disconnected {target} from voice.'],
  28: ['🤖', 'Bot added', 'create', '{actor} added the bot {target}.'],
  30: ['➕', 'Role created', 'create', '{actor} created the role {target}.'],
  31: ['✏️', 'Role edited', 'update', '{actor} edited the role {target}.'],
  32: ['🗑️', 'Role deleted', 'delete', '{actor} deleted a role.'],
  40: ['📨', 'Invite created', 'create', '{actor} created an invite to {channel}.'],
  41: ['📨', 'Invite edited', 'update', '{actor} edited an invite to {channel}.'],
  42: ['📨', 'Invite deleted', 'delete', '{actor} deleted an invite to {channel}.'],
  50: ['🪝', 'Webhook created', 'create', '{actor} created a webhook.'],
  51: ['🪝', 'Webhook edited', 'update', '{actor} edited a webhook.'],
  52: ['🪝', 'Webhook deleted', 'delete', '{actor} deleted a webhook.'],
  60: ['😀', 'Emoji added', 'create', '{actor} added the emoji {emoji}.'],
  61: ['😀', 'Emoji renamed', 'update', '{actor} renamed the emoji {emoji}.'],
  62: ['😀', 'Emoji deleted', 'delete', '{actor} deleted the emoji {emoji}.'],
  74: ['📌', 'Message pinned', 'update', '{actor} pinned a message in {channel}.'],
  75: ['📌', 'Message unpinned', 'update', '{actor} unpinned a message in {channel}.'],
  90: ['🏷️', 'Sticker added', 'create', '{actor} added a sticker.'],
  91: ['🏷️', 'Sticker edited', 'update', '{actor} edited a sticker.'],
  92: ['🏷️', 'Sticker deleted', 'delete', '{actor} deleted a sticker.'],
  110: ['🧵', 'Thread created', 'create', '{actor} created the thread {target}.'],
  111: ['🧵', 'Thread edited', 'update', '{actor} edited the thread {target}.'],
  112: ['🧵', 'Thread deleted', 'delete', '{actor} deleted a thread.'],
};

/**
 * Which log category each activity-log action belongs to (the channel comes from logging.routes).
 * Modeled on Sapphire's log types; Outpost has no stage, soundboard, scheduled events or AutoMod rules.
 */
export const LOG_CATEGORIES = {
  1: 'server', 21: 'server', 24: 'members', 25: 'members',
  10: 'channels', 11: 'channels', 12: 'channels', 13: 'channels', 14: 'channels', 15: 'channels', 74: 'channels', 75: 'channels',
  110: 'threads', 111: 'threads', 112: 'threads',
  20: 'moderation', 22: 'moderation', 23: 'moderation',
  26: 'voice', 27: 'voice',
  28: 'applications',
  30: 'roles', 31: 'roles', 32: 'roles',
  40: 'invites', 41: 'invites', 42: 'invites',
  50: 'webhooks', 51: 'webhooks', 52: 'webhooks',
  60: 'emojis', 61: 'emojis', 62: 'emojis', 90: 'emojis', 91: 'emojis', 92: 'emojis',
};
/** Categories that fall back to another one when they have no channel of their own. */
export const LOG_FALLBACK = { threads: 'channels', webhooks: 'channels', roles: 'server', members: 'server' };

// Message deletes are logged by the message logger instead, with the message text.
export const SKIPPED_ACTIONS = new Set([72, 73]);
const OVERWRITE_ACTIONS = new Set([13, 14, 15]);
const CHANNEL_TARGET = new Set([10, 11, 110, 111]);
const ROLE_TARGET = new Set([30, 31]);
const USER_TARGET = new Set([20, 22, 23, 24, 25, 26, 27, 28]);

// The @everyone role shares the server's ID and its mention renders badly, so name it plainly.
const roleMention = (id, guildId) => (id === guildId ? '@everyone' : `<@&${id}>`);

function targetMention(entry) {
  const id = entry.targetId;
  if (!id) return 'something';
  if (OVERWRITE_ACTIONS.has(entry.actionType)) return String(entry.options?.type ?? '0') === '1' ? `<@${id}>` : roleMention(id, entry.guildId);
  if (CHANNEL_TARGET.has(entry.actionType)) return `<#${id}>`;
  if (ROLE_TARGET.has(entry.actionType)) return roleMention(id, entry.guildId);
  if (USER_TARGET.has(entry.actionType)) return `<@${id}>`;
  return `\`${id}\``;
}

const change = (entry, key) => (entry.changes ?? []).find((c) => c.key === key);

function auditChannelId(entry) {
  const c = change(entry, 'channel_id');
  return entry.options?.channel_id ?? entry.options?.channelId ?? c?.newValue ?? c?.oldValue;
}

function channelOf(entry) {
  const id = auditChannelId(entry);
  return id ? `<#${id}>` : 'a channel';
}

/** Compact metadata for the activity categories that use a dedicated log card. */
export function activityCard(entry, description, guild, flags) {
  const { actionType, targetId } = entry;
  const { category } = description;
  if (!['invites', 'channels', 'members', 'moderation'].includes(category)) return null;

  let changes = entry.changes ?? [];
  const read = (key) => change(entry, key)?.newValue ?? change(entry, key)?.oldValue;
  const channelId = auditChannelId(entry) ?? (category === 'channels' && !OVERWRITE_ACTIONS.has(actionType) ? targetId : null);
  const rows = [];
  const add = (label, value) => {
    if (value != null && value !== '') rows.push(`**${label}:** ${value}`);
  };
  let kind = description.kind;
  let title = ACTIONS[actionType][1];
  let omit = [];
  if (category === 'invites') {
    const code = read('code') ?? targetId;
    const age = read('max_age');
    const maxUses = read('max_uses');
    const created = /^\d+$/.test(String(entry.id)) ? snowflakeTime(entry.id) : null;
    add('Code', code ? `\`${code}\`` : null);
    add('Channel', channelId ? `<#${channelId}>` : null);
    if (actionType === 40 && age != null) {
      add('Expires', Number(age) === 0 ? 'Never' : created ? `<t:${Math.floor(created / 1000) + Number(age)}:R>` : `${age} seconds after creation`);
    }
    if (actionType === 40 && maxUses != null) add('Max uses', Number(maxUses) === 0 ? '∞' : maxUses);
    omit = ['code', 'channel_id', ...(actionType === 40 ? ['max_age', 'max_uses'] : [])];
  } else if (category === 'channels') {
    const channel = channelId ? guild.channels?.get?.(channelId) : null;
    const name = channel?.name ?? read('name');
    const mention = channelId && actionType !== 12 ? `<#${channelId}>` : null;
    add('Name', [name, mention].filter(Boolean).join(' · '));
    add('ID', channelId ? `\`${channelId}\`` : null);
    omit = ['channel_id', ...(actionType === 11 ? [] : ['name'])];
    if (OVERWRITE_ACTIONS.has(actionType)) {
      if (actionType === 14) {
        title = channel?.type === ChannelType.GuildAnnouncement ? 'News channel permissions updated' : 'Channel permissions updated';
        kind = 'info';
      }
      add('Applies to', targetId ? targetMention(entry) : null);
      omit.push('type');
    }
  } else {
    add('User', targetId ? `<@${targetId}>` : null);
    if (actionType === 25) {
      const snapshot = change(entry, 'roles');
      changes = changes.filter(({ key }) => key !== 'roles');
      if (Array.isArray(snapshot?.oldValue) && Array.isArray(snapshot?.newValue)) {
        const ids = (roles) => new Set(roles.map((role) => role?.id ?? role).filter((id) => typeof id === 'string'));
        const before = ids(snapshot.oldValue);
        const after = ids(snapshot.newValue);
        for (const [key, from, to] of [['$add', before, after], ['$remove', after, before]]) {
          const roles = [...to].filter((id) => !from.has(id)).map((id) => ({ id }));
          if (roles.length && !changes.some((item) => item.key === key)) changes.push({ key, newValue: roles });
        }
        if (!changes.length && !entry.reason) return { skip: true };
      }
      const added = changes.some(({ key }) => key === '$add');
      const removed = changes.some(({ key }) => key === '$remove');
      title = added && !removed ? 'User roles added' : removed && !added ? 'User roles removed' : 'User roles updated';
      kind = added && !removed ? 'create' : removed && !added ? 'delete' : 'update';
    }
  }
  const details = formatChanges(changes.filter(({ key }) => !omit.includes(key)), flags,
    description.kind === 'create' ? 'create' : description.kind === 'delete' && !OVERWRITE_ACTIONS.has(actionType) ? 'delete' : 'update',
    { targetId });
  rows.push(...details.map((line) => line.replace(/^• /, '').replace(/^➕ Added role: /, '**Added:** ').replace(/^➖ Removed role: /, '**Removed:** ')));
  add('Reason', entry.reason || (category === 'moderation' ? 'No reason given' : null));
  return { title, kind, summary: rows.length ? rows.join('\n').split('\n').map((line) => `> ${line}`).join('\n') : description.summary };
}

/** Shows the emoji itself (when it still exists) plus its :name:. */
function emojiOf(entry) {
  const name = change(entry, 'name');
  const animated = change(entry, 'animated')?.newValue ?? change(entry, 'animated')?.oldValue;
  const current = name?.newValue ?? name?.oldValue ?? 'emoji';
  if (entry.actionType === 62 || !entry.targetId) return `\`:${current}:\``;
  const icon = `<${animated ? 'a' : ''}:${current}:${entry.targetId}>`;
  if (entry.actionType === 61 && name?.oldValue && name?.newValue) return `${icon} from \`:${name.oldValue}:\` to \`:${name.newValue}:\``;
  return `${icon} \`:${current}:\``;
}

/** Builds a log card description, or null to skip the entry. `links.inviteBase` makes invite codes clickable. */
export function describeAuditEntry(entry, flags = {}, links = {}) {
  if (SKIPPED_ACTIONS.has(entry.actionType)) return null;
  const [icon, title, kind, template] = ACTIONS[entry.actionType] ?? ['📝', `Server action #${entry.actionType}`, 'update', '{actor} made a change.'];
  const summary = template
    .replace('{actor}', entry.userId ? `<@${entry.userId}>` : 'Someone')
    .replace('{target}', targetMention(entry))
    .replace('{channel}', channelOf(entry))
    .replace('{emoji}', emojiOf(entry));
  const mode = kind === 'create' ? 'create' : kind === 'delete' && !OVERWRITE_ACTIONS.has(entry.actionType) ? 'delete' : 'update';
  // The summary already names the emoji/channel, so leave those out of the details.
  const skip = new Set(entry.actionType >= 60 && entry.actionType <= 62 ? ['name', 'animated'] : entry.actionType >= 40 && entry.actionType <= 42 ? ['channel_id'] : []);
  const details = formatChanges((entry.changes ?? []).filter((c) => !skip.has(c.key)), flags, mode, { ...links, targetId: entry.targetId });
  if (entry.reason) details.push(`📝 **Reason:** ${entry.reason}`);
  return { kind, title: `${icon} ${title}`, summary, details, actorId: entry.userId ?? null, targetId: entry.targetId ?? null, category: LOG_CATEGORIES[entry.actionType] ?? 'server' };
}
