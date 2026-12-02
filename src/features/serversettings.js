// !settings and !set: each server changes its own settings; config.json stays the defaults for all servers.
import { SETTABLE, parseSetting, getPath } from '../settings.js';

const show = (v) => (Array.isArray(v) ? (v.length ? v.join(', ') : '(none)') : typeof v === 'boolean' ? (v ? 'on' : 'off') : v === undefined || v === null || v === '' ? '(not set)' : String(v));

export function setupServerSettings(ctx) {
  const { config, PermissionFlags: P } = ctx;
  // Channel settings hold IDs: show them as clickable mentions (older name values still resolve).
  const showFor = (guild, def, v) => (def?.type === 'channel' && v ? ctx.channelLabel(guild, v)
    : def?.type === 'channels' && Array.isArray(v) && v.length ? v.map((x) => ctx.channelLabel(guild, x)).join(', ') : show(v));

  ctx.command({
    name: 'settings', category: 'Setup', perm: P.ManageGuild, usage: 'settings',
    description: "this server's settings (change with !set)",
    run: async ({ message, guild }) => {
      const own = ctx.settings?.overrides(guild.id) ?? {};
      const current = ctx.settings?.for(guild.id) ?? config;
      const lines = Object.entries(SETTABLE).map(([name, def]) => {
        const changed = def.path in own ? ' ✏️' : '';
        return `\`${name}\` ${showFor(guild, def, getPath(current, def.path))}${changed}`;
      });
      await message.reply(
        `**⚙️ Settings for ${guild.name}** (✏️ = changed for this server; the rest are defaults)\n` +
        `${lines.join('\n')}\n\nChange one with \`${config.prefix}set <name> <value>\`, e.g. \`${config.prefix}set modlog #mod-log\` or ` +
        `\`${config.prefix}set staffroles @Admin @Mods\`. \`${config.prefix}set <name> reset\` goes back to the default.`,
      );
    },
  });

  ctx.command({
    name: 'set', category: 'Setup', perm: P.ManageGuild, usage: 'set <name> <value>',
    description: 'change a setting for this server',
    run: async ({ message, guild, args }) => {
      const name = (args[0] ?? '').toLowerCase();
      const def = SETTABLE[name];
      if (!def) {
        return message.reply(`Unknown setting. These can be changed:\n${Object.entries(SETTABLE).map(([n, d]) => `\`${n}\` ${d.about}`).join('\n')}`);
      }
      const raw = args.slice(1).join(' ');
      if (/^(reset|default)$/i.test(raw.trim())) {
        ctx.settings.reset(guild.id, def.path, { by: message.author?.id, channelId: message.channelId, source: '!set' });
        return message.reply(`↩️ \`${name}\` is back to the default: **${showFor(guild, def, getPath(ctx.settings.for(guild.id), def.path))}**.`);
      }
      const parsed = parseSetting(def, raw, guild);
      if (parsed.error) return message.reply(`${parsed.error} (\`${name}\` is a ${def.type === 'roles' ? 'list of roles' : def.type})`);
      ctx.settings.set(guild.id, def.path, parsed.value, { by: message.author?.id, channelId: message.channelId, source: '!set' });
      const after = await ctx.selfCheck?.(guild).catch(() => []) ?? [];
      const warn = after.length ? `\n⚠️ The bot can't fully use this yet:\n${after.join('\n')}` : '';
      await message.reply(`✅ \`${name}\` is now **${showFor(guild, def, parsed.value)}** for this server.${warn}`);
    },
  });
}
