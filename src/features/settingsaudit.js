// Settings audit log: every settings change (!set, !autosetup, !punishment, !aichat, !freegames, the
// web dashboard) is recorded with who, where from, old and new value, in data/settings-audit.json,
// and posted as a small card in the mod log. !settingslog shows the latest; the dashboard lists them.
import { join } from 'node:path';
import { JsonFile } from '../jsonfile.js';
import { SETTABLE } from '../settings.js';

const KEEP = 2000;
const nameOf = (path) => Object.entries(SETTABLE).find(([, d]) => d.path === path)?.[0] ?? path;
export const showValue = (v) => (Array.isArray(v) ? (v.length ? v.join(', ') : '(none)') : typeof v === 'boolean' ? (v ? 'on' : 'off')
  : v === undefined || v === null || v === '' ? '(not set)' : typeof v === 'object' ? (Object.values(v).join(', ') || '(none)').slice(0, 160) : String(v));

export function setupSettingsAudit(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const store = new JsonFile(join(ctx.dataDir, 'settings-audit.json'), { entries: [] });

  function record(change) {
    const entry = {
      at: new Date().toISOString(), guildId: change.guildId, by: change.by ?? null, source: change.source ?? 'unknown',
      setting: nameOf(change.path), path: change.path, old: change.old ?? null, value: change.value ?? null, reset: !!change.reset,
    };
    store.data.entries.push(entry);
    if (store.data.entries.length > KEEP) store.data.entries.splice(0, store.data.entries.length - KEEP);
    store.save();
    const guild = client.guilds?.get?.(change.guildId);
    if (guild && ctx.log) {
      ctx.withGuild(guild, () => ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'info', title: '⚙️ Setting changed',
        summary: `\`${entry.setting}\`: ${showValue(entry.old)} → **${showValue(entry.value)}**${entry.reset ? ' (reset to default)' : ''}`,
        fields: [['By', entry.by ? `<@${entry.by}>` : 'unknown'], ['Via', entry.source]],
      }))).catch?.(() => {});
    }
    return entry;
  }

  ctx.settings?.onChange?.(record);
  const list = (guildId, limit = 50) => store.data.entries.filter((e) => e.guildId === guildId).slice(-limit).reverse();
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
