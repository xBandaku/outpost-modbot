// Channel settings health: !fixchannels turns name-based channel settings into IDs, !ignored lists the ignore lists,
// and scanChannelSettings() feeds the setup-gap warnings (stale IDs, names that match several channels).
import { SETTABLE, getPath } from '../settings.js';

const NOT_POSTABLE = new Set([2, 4, 13]); // voice, category, stage: same exclusion as ctx.findChannel

/**
 * Looks at every channel-type setting for this server.
 * Returns { fixable, missing, stale, ambiguous }: each an array of entries with a `key` (the !set name).
 *  fixable   a name that matches exactly one channel (to: the ID value to store)
 *  missing   a name that matches no channel
 *  stale     an ID whose channel no longer exists
 *  ambiguous a name shared by several channels (never auto-picked)
 */
export function scanChannelSettings(ctx, guild) {
  const current = ctx.settings?.for?.(guild.id) ?? ctx.config;
  const all = [...(guild.channels?.values?.() ?? [])];
  const byName = (name) => all.filter((c) => !NOT_POSTABLE.has(c.type) && c.name?.toLowerCase() === name.toLowerCase());
  const check = (ref) => {
    const text = String(ref ?? '').trim().replace(/^<#(\d+)>$/, '$1');
    if (/^\d+$/.test(text)) return guild.channels?.get?.(text) ? { state: 'ok' } : { state: 'stale' };
    const hits = byName(text.replace(/^#/, ''));
    if (hits.length === 1) return { state: 'fix', id: hits[0].id };
    return hits.length ? { state: 'ambiguous', count: hits.length } : { state: 'missing' };
  };

  const out = { fixable: [], missing: [], stale: [], ambiguous: [] };
  for (const [key, def] of Object.entries(SETTABLE)) {
    if (def.type !== 'channel' && def.type !== 'channels') continue;
    const value = getPath(current, def.path);
    const refs = def.type === 'channels' ? (Array.isArray(value) ? value : []) : (value ? [value] : []);
    let changed = false;
    const next = refs.map((ref) => {
      const r = check(ref);
      if (r.state === 'fix') { changed = true; return r.id; }
      if (r.state === 'missing') out.missing.push({ key, value: ref });
      if (r.state === 'stale') out.stale.push({ key, value: ref });
      if (r.state === 'ambiguous') out.ambiguous.push({ key, value: ref, count: r.count });
      return ref;
    });
    if (changed) out.fixable.push({ key, from: refs, to: def.type === 'channels' ? next : next[0] });
  }
  return out;
}

export function setupChannelCheck(ctx) {
  const { config, PermissionFlags: P } = ctx;
  const label = (guild, ref) => ctx.channelLabel(guild, ref);

  ctx.command({
    name: 'fixchannels', category: 'Setup', perm: P.ManageGuild, usage: 'fixchannels [apply]',
    description: 'find channel settings stored by name and switch them to channel IDs (preview first, `apply` to do it)',
    run: async ({ message, guild, args }) => {
      if (!ctx.settings) return message.reply("Per-server settings aren't available here.");
      const scan = scanChannelSettings(ctx, guild);
      const apply = (args[0] ?? '').toLowerCase() === 'apply';
      if (apply) {
        for (const f of scan.fixable) {
          ctx.settings.set(guild.id, SETTABLE[f.key].path, f.to, { by: message.author?.id, channelId: message.channelId, source: '!fixchannels' });
        }
      }
      if (apply && scan.fixable.length) {
        // One summary card instead of a "Counting → Counting" card per setting.
        await ctx.log(guild, config.channels.modLog, ctx.card({
          kind: 'update', title: '🔧 Channel settings switched to IDs',
          author: message.author?.id ? await Promise.resolve(ctx.resolveUser?.(guild, message.author.id)).catch(() => undefined) : undefined,
          summary: `**${scan.fixable.length}** setting${scan.fixable.length === 1 ? '' : 's'} now point at their channels by ID, so renaming a channel can't break them.`,
          details: scan.fixable.map((f) => `\`${f.key}\` → ${[].concat(f.to).map((id) => `<#${id}>`).join(', ')}`),
          footer: `Run by ${message.author?.id ?? 'unknown'} · !fixchannels`,
        }));
      }
      const lines = [];
      for (const f of scan.fixable) {
        const to = [].concat(f.to).map((id) => `<#${id}>`).join(', ');
        lines.push(`${apply ? '✅' : '🔧'} \`${f.key}\` ${f.from.join(', ')} → ${to}`);
      }
      for (const a of scan.ambiguous) lines.push(`⚠️ \`${a.key}\` "${a.value}" matches **${a.count}** channels; pick one with \`${config.prefix}set ${a.key} #channel\``);
      for (const s of scan.stale) lines.push(`🗑️ \`${s.key}\` points at a deleted channel (${s.value}); fix with \`${config.prefix}set ${s.key} #channel\``);
      for (const m of scan.missing) lines.push(`❔ \`${m.key}\` "${m.value}" doesn't match any channel (left as it is)`);
      if (!lines.length) return message.reply('✅ Every channel setting already points at a real channel by ID.');
      const head = !scan.fixable.length ? 'Nothing to convert.'
        : apply ? `Switched **${scan.fixable.length}** setting${scan.fixable.length === 1 ? '' : 's'} to channel IDs.`
          : `**${scan.fixable.length}** setting${scan.fixable.length === 1 ? '' : 's'} can switch to channel IDs. Nothing changed yet: run \`${config.prefix}fixchannels apply\`.`;
      await message.reply(`${head}\n${lines.join('\n')}`.slice(0, 1900));
    },
  });

  // The ignore lists live in config.json (they aren't settable with !set), so show what they resolve to.
  ctx.command({
    name: 'ignored', category: 'Setup', perm: P.ManageGuild, usage: 'ignored',
    description: 'which channels automod, leveling and logging skip (and any that no longer exist)',
    run: async ({ message, guild }) => {
      const cfg = ctx.settings?.for?.(guild.id) ?? config;
      const lists = [['Automod', cfg.automod?.ignoreChannels], ['Leveling', cfg.leveling?.ignoreChannels], ['Logging', cfg.logging?.ignoreChannels]];
      const lines = lists.map(([name, list]) => {
        const shown = (list ?? []).map((ref) => (ctx.findChannel(guild, ref) ? label(guild, ref) : `❌ ${ref} (no such channel)`));
        return `**${name}** skips ${shown.length ? shown.join(', ') : 'nothing'}`;
      });
      await message.reply(lines.join('\n'));
    },
  });
}
