// Join-time guards: ban-evasion alt detection, and raid mode (automatic slowmode while a raid is happening).
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';
import { findAlt } from '../alts.js';
import { accountAgeDays, formatAge } from '../raid.js';

const DAY = 864e5;

export function setupGuard(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const altCfg = ctx.live(() => ({ enabled: true, rememberDays: 180, ...(config.altDetection ?? {}) }));
  const raidCfg = ctx.live(() => ({ slowmodeSeconds: 30, slowmodeMinutes: 10, slowmodeChannels: ['hangout'], ...(config.raid ?? {}) }));
  const store = new JsonFile(join(ctx.dataDir, 'guard.json'), { banned: [], raidMode: null });

  // ---------- alt detection ----------

  const namesOf = (user) => [user?.username, user?.globalName].filter(Boolean);

  client.on(Events.GuildBanAdd, (ban) => {
    if (!altCfg.enabled || !ban?.user || ban.user.bot) return;
    const cutoff = Date.now() - altCfg.rememberDays * DAY;
    store.data.banned = store.data.banned.filter((b) => b.at > cutoff && b.userId !== ban.user.id);
    store.data.banned.push({ userId: ban.user.id, names: namesOf(ban.user), guildId: ban.guildId, at: Date.now(), reason: ban.reason ?? null });
    store.save();
  });

  /** For !whois: does this user's name look like someone banned here recently? (match or null) */
  ctx.altMatch = (guildId, user) => {
    const cutoff = Date.now() - (altCfg.rememberDays ?? 180) * DAY;
    const recent = (store.data.banned ?? []).filter((b) => b.at > cutoff && b.guildId === guildId && b.userId !== user?.id);
    return findAlt(namesOf(user), recent);
  };

  async function checkAlt(member) {
    if (!altCfg.enabled) return;
    const cutoff = Date.now() - altCfg.rememberDays * DAY;
    const recent = store.data.banned.filter((b) => b.at > cutoff && b.guildId === member.guild.id && b.userId !== member.id);
    const hit = findAlt(namesOf(member.user), recent);
    if (!hit) return;
    ctx.stat?.('altFlag');
    const age = accountAgeDays(member.id);
    const logMsg = await ctx.log(member.guild, config.channels.automodLog, ctx.card({
      kind: 'danger', title: '🕵️ Possible ban evasion', author: member.user,
      summary: `<@${member.id}> just joined, and their name looks like **${hit.name}** (<@${hit.entry.userId}>), who was banned ${formatAge((Date.now() - hit.entry.at) / DAY)} ago.`,
      details: [
        `🔎 **Match:** ${hit.why}`,
        `🗓️ **Account age:** ${formatAge(age)}${age < 7 ? ' ⚠️ new account' : ''}`,
        hit.entry.reason && `📝 **Original ban reason:** ${hit.entry.reason}`,
        'Nothing was done automatically: names can match by chance. Check before acting.',
        '🎛️ React to act: ⏱️ timeout 1h · 👢 kick · 🔨 ban',
      ].filter(Boolean),
      footer: `User ID ${member.id} · Banned user ID ${hit.entry.userId}`,
    }));
    await ctx.attachActions?.(logMsg, { guildId: member.guild.id, targetId: member.id });
  }

  client.on(Events.GuildMemberAdd, (member) => {
    if (member.user?.bot) return;
    checkAlt(member).catch((e) => console.warn(`[alts] ${e.message}`));
  });

  // ---------- raid mode: slowmode on busy channels for a few minutes ----------

  // One raid mode per server (keyed by server ID). Older versions kept a single `raidMode` for the whole
  // bot, so a raid in a second server "extended" the first server's raid mode and slowed nothing down.
  store.data.raidModes ??= {};
  if (store.data.raidMode) {
    store.data.raidModes[store.data.raidMode.guildId] = store.data.raidMode;
    store.data.raidMode = null;
    store.save();
  }
  const raidTimers = new Map(); // guildId -> timer

  async function setSlowmode(guild, channelId, seconds) {
    const channel = guild.channels.get(channelId) ?? (await client.channels.resolve(channelId).catch(() => null));
    if (!channel) throw new Error('channel not found');
    await channel.edit({ rateLimitPerUser: seconds });
  }

  /** Ends raid mode in one server (or the only one running): puts each channel's old slowmode back. */
  async function endRaidMode(reason = 'Raid mode ended', guildId = null) {
    const ids = Object.keys(store.data.raidModes);
    const id = guildId ?? (ids.length === 1 ? ids[0] : null);
    const mode = id ? store.data.raidModes[id] : null;
    if (!mode) return false;
    clearTimeout(raidTimers.get(id));
    raidTimers.delete(id);
    const guild = client.guilds.get(mode.guildId);
    delete store.data.raidModes[id];
    store.save();
    if (!guild) return true;
    for (const [cid, prev] of Object.entries(mode.previous)) await setSlowmode(guild, cid, prev).catch(() => {});
    await ctx.log(guild, config.channels.automodLog, ctx.card({
      kind: 'create', title: '✅ Raid mode off', summary: `${reason}. Slowmode is back to normal in ${Object.keys(mode.previous).map((c) => `<#${c}>`).join(', ')}.`,
    }));
    return true;
  }

  function scheduleEnd(guildId) {
    const mode = store.data.raidModes[guildId];
    if (!mode) return;
    clearTimeout(raidTimers.get(guildId));
    const t = setTimeout(() => ctx.withGuild(guildId, () => endRaidMode('Raid mode ended', guildId)).catch((e) => console.warn(`[raidmode] ${e.message}`)), Math.min(2 ** 31 - 1, Math.max(0, mode.until - Date.now())));
    t.unref?.();
    raidTimers.set(guildId, t);
  }

  /** Starts (or extends) raid mode in a server. Returns a line for the raid alert, or null if it's off / failed. */
  ctx.startRaidMode = async (guild, minutes = raidCfg.slowmodeMinutes) => {
    if (!raidCfg.slowmodeSeconds || !raidCfg.slowmodeChannels?.length) return null;
    const until = Date.now() + minutes * 60e3;
    const current = store.data.raidModes[guild.id];
    if (current) { // already on here: just extend it
      current.until = Math.max(current.until, until);
      store.save();
      scheduleEnd(guild.id);
      return `🐢 Raid mode extended (slowmode until ${new Date(current.until).toLocaleTimeString('en-GB', { timeStyle: 'short' })})`;
    }
    const previous = {};
    const failed = [];
    for (const name of raidCfg.slowmodeChannels) {
      const ch = ctx.findChannel(guild, name);
      if (!ch) continue;
      try {
        previous[ch.id] = ch.rateLimitPerUser ?? 0;
        await setSlowmode(guild, ch.id, raidCfg.slowmodeSeconds);
      } catch (err) {
        delete previous[ch.id];
        failed.push(`#${name} (${err.message})`);
      }
    }
    if (!Object.keys(previous).length) return failed.length ? `⚠️ Couldn't turn on slowmode: ${failed.join(', ')}` : null;
    store.data.raidModes[guild.id] = { guildId: guild.id, until, previous };
    store.save();
    scheduleEnd(guild.id);
    return `🐢 **Raid mode on:** ${raidCfg.slowmodeSeconds}s slowmode in ${Object.keys(previous).map((id) => `<#${id}>`).join(', ')} for ${minutes} min` +
      `${failed.length ? ` (failed: ${failed.join(', ')})` : ''}. \`${config.prefix}raidmode off\` ends it early.`;
  };
  ctx.endRaidMode = endRaidMode;

  ctx.command({
    name: 'raidmode', category: 'Moderation', perm: P.ManageChannels, usage: 'raidmode on|off [minutes]',
    description: 'turn raid mode (slowmode on busy channels) on or off',
    run: async ({ message, guild, moderator, args }) => {
      const mode = (args[0] ?? '').toLowerCase();
      if (mode === 'off') {
        return message.reply(await endRaidMode(`Ended by ${moderator.user?.username ?? 'staff'}`, guild.id) ? '✅ Raid mode is off.' : 'Raid mode is not on.');
      }
      if (mode !== 'on') return message.reply(`Usage: \`${config.prefix}raidmode on [minutes]\` or \`${config.prefix}raidmode off\``);
      const minutes = Math.min(24 * 60, Math.max(1, Number.parseInt(args[1], 10) || raidCfg.slowmodeMinutes));
      const line = await ctx.startRaidMode(guild, minutes);
      await message.reply(line ?? `Raid mode has no channels to slow down. Set \`raid.slowmodeChannels\` in config.json.`);
    },
  });

  client.on(Events.Ready, () => {
    for (const [guildId, mode] of Object.entries(store.data.raidModes)) {
      if (mode.until <= Date.now()) ctx.withGuild(guildId, () => endRaidMode('Raid mode ended while the bot was offline', guildId)).catch(() => {});
      else scheduleEnd(guildId);
    }
  });
}
