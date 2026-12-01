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

  let raidTimer = null;

  async function setSlowmode(guild, channelId, seconds) {
    const channel = guild.channels.get(channelId) ?? (await client.channels.resolve(channelId).catch(() => null));
    await channel.edit({ rateLimitPerUser: seconds });
  }

  /** Ends raid mode: puts each channel's old slowmode back. */
  async function endRaidMode(reason = 'Raid mode ended') {
    const mode = store.data.raidMode;
    if (!mode) return false;
    clearTimeout(raidTimer);
    const guild = client.guilds.get(mode.guildId);
    store.data.raidMode = null;
    store.save();
    if (!guild) return true;
    for (const [id, prev] of Object.entries(mode.previous)) await setSlowmode(guild, id, prev).catch(() => {});
    await ctx.log(guild, config.channels.automodLog, ctx.card({
      kind: 'create', title: '✅ Raid mode off', summary: `${reason}. Slowmode is back to normal in ${Object.keys(mode.previous).map((id) => `<#${id}>`).join(', ')}.`,
    }));
    return true;
  }

  function scheduleEnd() {
    const mode = store.data.raidMode;
    if (!mode) return;
    clearTimeout(raidTimer);
    raidTimer = setTimeout(() => ctx.withGuild(mode.guildId, () => endRaidMode()).catch((e) => console.warn(`[raidmode] ${e.message}`)), Math.max(0, mode.until - Date.now()));
    raidTimer.unref?.();
  }

  /** Starts (or extends) raid mode. Returns a line for the raid alert, or null if it's off / failed. */
  ctx.startRaidMode = async (guild, minutes = raidCfg.slowmodeMinutes) => {
    if (!raidCfg.slowmodeSeconds || !raidCfg.slowmodeChannels?.length) return null;
    const until = Date.now() + minutes * 60e3;
    if (store.data.raidMode) { // already on: just extend it
      store.data.raidMode.until = Math.max(store.data.raidMode.until, until);
      store.save();
      scheduleEnd();
      return `🐢 Raid mode extended (slowmode until ${new Date(store.data.raidMode.until).toLocaleTimeString('en-GB', { timeStyle: 'short' })})`;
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
    store.data.raidMode = { guildId: guild.id, until, previous };
    store.save();
    scheduleEnd();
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
        return message.reply(await endRaidMode(`Ended by ${moderator.user?.username ?? 'staff'}`) ? '✅ Raid mode is off.' : 'Raid mode is not on.');
      }
      if (mode !== 'on') return message.reply(`Usage: \`${config.prefix}raidmode on [minutes]\` or \`${config.prefix}raidmode off\``);
      const minutes = Math.min(24 * 60, Math.max(1, Number.parseInt(args[1], 10) || raidCfg.slowmodeMinutes));
      const line = await ctx.startRaidMode(guild, minutes);
      await message.reply(line ?? `Raid mode has no channels to slow down. Set \`raid.slowmodeChannels\` in config.json.`);
    },
  });

  client.on(Events.Ready, () => {
    if (!store.data.raidMode) return;
    if (store.data.raidMode.until <= Date.now()) endRaidMode('Raid mode ended while the bot was offline').catch(() => {});
    else scheduleEnd();
  });
}
