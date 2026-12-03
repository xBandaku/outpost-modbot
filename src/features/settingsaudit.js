// Settings audit log: every settings change (!set, !autosetup, !punishment, !aichat, !freegames, the
// web dashboard) is recorded with who, where from, old and new value, in data/settings-audit.json,
// and posted as a small card in the mod log. !settingslog shows the latest; the dashboard lists them.
import { join } from 'node:path';
import { JsonFile } from '../jsonfile.js';
import { SETTABLE } from '../settings.js';
import { channelPermissions, missingPerms } from '../perms.js';

const KEEP = 2000;
const nameOf = (path) => Object.entries(SETTABLE).find(([, d]) => d.path === path)?.[0] ?? path;
export const showValue = (v) => (Array.isArray(v) ? (v.length ? v.join(', ') : '(none)') : typeof v === 'boolean' ? (v ? 'on' : 'off')
  : v === undefined || v === null || v === '' ? '(not set)' : typeof v === 'object' ? (Object.values(v).join(', ') || '(none)').slice(0, 160) : String(v));

const SEND_NEEDS = ['ViewChannel', 'SendMessages', 'EmbedLinks'];

export function setupSettingsAudit(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const store = new JsonFile(join(ctx.dataDir, 'settings-audit.json'), { entries: [] });

  function record(change) {
    const entry = {
      at: new Date().toISOString(), guildId: change.guildId, by: change.by ?? null, source: change.source ?? 'unknown',
      ...(change.batchId ? { batchId: change.batchId } : {}),
      setting: nameOf(change.path), path: change.path, old: change.old ?? null, value: change.value ?? null, reset: !!change.reset,
      channelId: change.channelId ?? null, // where the command was typed (not set for the dashboard)
    };
    const guild = client.guilds?.get?.(change.guildId);
    // A name swapped for the ID of the same channel/role (!fixchannels) changes nothing a person would notice.
    entry.cosmetic = !!guild && sameTarget(guild, SETTABLE[entry.setting], entry.old, entry.value);
    store.data.entries.push(entry);
    if (store.data.entries.length > KEEP) store.data.entries.splice(0, store.data.entries.length - KEEP);
    store.save();
    if (guild && ctx.log && !entry.cosmetic) {
      ctx.withGuild(guild, async () => ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'info', title: '⚙️ Setting changed', author: entry.by ? await Promise.resolve(ctx.resolveUser?.(guild, entry.by)).catch(() => undefined) : undefined, // no avatar beats no log
        ...describeChange(guild, entry),
      }))).catch?.((err) => console.warn(`[settings audit] ${err.message}`));
    }
    return entry;
  }

  /** Can the bot post embeds in this channel? Same calculation as the startup self-check. */
  function botProblem(guild, channel) {
    const me = guild.members?.me;
    if (!me || !channel) return null;
    const p = channelPermissions({
      guildId: guild.id, everyonePerms: guild.roles?.get?.(guild.id)?.permissions,
      memberRoles: [...(me.roles?.cache?.values?.() ?? [])], memberId: me.id,
      overwrites: channel.permissionOverwrites?.cache ?? new Map(), adminBit: P.Administrator,
    });
    const missing = missingPerms(p, SEND_NEEDS, P);
    return missing.length ? missing : null;
  }

  /** Do two stored values point at the same channel(s) or role(s)? (One may be an older name, the other an ID.) */
  function sameTarget(guild, def, a, b) {
    const find = def?.type === 'channel' || def?.type === 'channels' ? (x) => ctx.findChannel(guild, x)?.id
      : def?.type === 'role' || def?.type === 'roles' ? (x) => ctx.findRole(guild, x)?.id : null;
    if (!find || a === undefined || a === null || b === undefined || b === null) return false;
    const ids = (v) => [].concat(v).map(find);
    const x = ids(a);
    const y = ids(b);
    return x.length === y.length && x.length > 0 && x.every(Boolean) && JSON.stringify([...x].sort()) === JSON.stringify([...y].sort()) && JSON.stringify([].concat(a)) !== JSON.stringify([].concat(b));
  }

  /** A value the way an admin wants to read it: channels and roles as clickable links, the rest as text. */
  function pretty(guild, def, v) {
    const one = (x) => {
      if (def?.type === 'channel' || def?.type === 'channels') { const c = x && ctx.findChannel(guild, x); return c ? `<#${c.id}>` : `**${x}** (no such channel)`; }
      if (def?.type === 'role' || def?.type === 'roles') { const r = x && ctx.findRole(guild, x); return r ? `<@&${r.id}>` : `**${x}** (no such role)`; }
      return `**${showValue(x)}**`;
    };
    if (Array.isArray(v)) return v.length ? v.map(one).join(', ') : '(none)';
    return v === undefined || v === null || v === '' ? '(not set)' : one(v);
  }

  /** summary / details / fields / footer for the "Setting changed" card. */
  function describeChange(guild, entry) {
    const def = SETTABLE[entry.setting];
    const was = def ? pretty(guild, def, entry.old).replace(/\*\*/g, '') : showValue(entry.old);
    const now = def ? pretty(guild, def, entry.value) : `**${showValue(entry.value)}**`;
    const details = [];
    if (def?.about) details.push(`📖 **What it does:** ${def.about}`);
    if (entry.reset) details.push('↩️ Reset to the default value.');
    if (def?.type === 'channel' && entry.value) {
      const ch = ctx.findChannel(guild, entry.value);
      const missing = botProblem(guild, ch);
      if (missing) details.push(`⚠️ **The bot can't post there yet:** missing ${missing.join(', ')}. Give the bot role those permissions in <#${ch.id}>.`);
      else if (ch) details.push(`✅ The bot can post in <#${ch.id}>.`);
    }
    const via = entry.source === 'dashboard' ? 'Dashboard' : entry.source;
    // Short values read best on one line; long ones (role or channel lists) stack so neither side gets lost.
    const long = was.length + now.length > 70;
    return {
      summary: long ? `\`${entry.setting}\` changed
**Before:** ${was}
**After:** ${now}` : `\`${entry.setting}\` changed: ${was} → ${now}`,
      details,
      fields: [['By', entry.by ? `<@${entry.by}>` : 'unknown'], ['Via', via], entry.channelId ? ['Typed in', `<#${entry.channelId}>`] : null],
      footer: `${entry.by ? `User ID ${entry.by} · ` : ''}setting: ${entry.path}`,
    };
  }

  ctx.settings?.onChange?.(record);
  const list = (guildId, limit = 50, matches) => store.data.entries.filter((e) => e.guildId === guildId && !e.cosmetic && (!matches || matches(e))).slice(-limit).reverse();
  ctx.settingsAudit = { store, record, list };

  ctx.command({
    name: 'settingslog', category: 'Setup', perm: P.ManageGuild, usage: 'settingslog [count]',
    description: 'who changed which setting, from where',
    run: async ({ message, guild, args }) => {
      const n = Math.min(25, Math.max(1, Number(args[0]) || 10));
      const rows = list(guild.id, n);
      if (!rows.length) return message.reply('No settings changes recorded yet.');
      const when = (t) => `<t:${Math.floor(Date.parse(t) / 1000)}:R>`;
      return message.reply(`⚙️ **Last ${rows.length} settings changes:**\n${rows.map((e) => `${when(e.at)} \`${e.setting}\` ${showValue(e.old)} → **${showValue(e.value)}** · ${e.by ? `<@${e.by}>` : '?'} via ${e.source}`).join('\n')}`);
    },
  });
}
