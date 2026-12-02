// Server protection: a honeypot channel that catches spam bots, and anti-nuke for mass deletes/bans.
import { Events } from '@fluxerjs/core';
import { NukeTracker, NUKE_ACTIONS, DANGEROUS_PERMS } from '../antinuke.js';

const NICE = { channelDelete: 'channels deleted', roleDelete: 'roles deleted', ban: 'bans', kick: 'kicks' };

export function setupProtection(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const ownerPing = (guild) => (guild.ownerId ? `<@${guild.ownerId}>` : undefined);

  // ---------- honeypot: anyone who posts in #honeypot is treated as a spam bot ----------

  const hp = ctx.live(() => config.honeypot ?? {}); // per server

  ctx.command({
    name: 'honeypot', category: 'Setup', perm: P.ManageGuild, usage: 'honeypot [test]',
    description: 'post the "do not post here" warning in this channel (`test` shows what would happen, without doing it)',
    run: async ({ message, guild, args }) => {
      if ((args?.[0] ?? '').toLowerCase() === 'test') {
        // Dry run: say what would happen, change nothing, ban nobody.
        const trap = hp.channel ? ctx.findChannel(guild, hp.channel) : null;
        const verb = { timeout: 'timed out', kick: 'kicked' }[hp.action] ?? 'banned';
        return message.reply([
          `🧪 **Honeypot test** (nothing was done)`,
          `Status: ${hp.enabled ? '✅ on' : '❌ off: nobody is actioned until it is turned on'}`,
          `Trap channel: ${trap ? `<#${trap.id}>` : `❌ ${hp.channel ? `${ctx.channelLabel(guild, hp.channel)} doesn't exist` : 'not set'} (\`${config.prefix}set honeypotchannel #channel\`)`}`,
          `A non-staff member who posts there would be **${verb}**. Bots, staff and exempt roles are left alone.`,
        ].join('\n'));
      }
      await client.channels.send(message.channelId, { embeds: [ctx.card({
        kind: 'danger', title: '🚫 Do not post in this channel',
        summary: `This channel is a trap for spam bots. **Anyone who sends a message here is automatically ${hp.action === 'timeout' ? 'timed out' : hp.action === 'kick' ? 'kicked' : 'banned'}.**`,
        details: ['Real members can ignore this channel. Bots post everywhere without reading, which is how we catch them.'],
      })] });
      ctx.markBotDeleted(message.id);
      await message.delete().catch(() => {});
    },
  });

  client.on(Events.MessageCreate, async (message) => {
    if (!hp.enabled || !message.guildId || message.author.bot) return;
    if (ctx.parseCommand(message.content)?.name === 'honeypot') return; // staff setting it up
    try {
      const guild = message.guild ?? (await message.resolveGuild());
      if (!ctx.isChannelRef(guild.channels.get(message.channelId) ?? { id: message.channelId }, hp.channel)) return;
      const member = message.member ?? (await guild.members.resolve(message.author.id).catch(() => null));
      if (!member || ctx.isExempt(member)) return; // staff testing it are left alone

      ctx.markBotDeleted(message.id);
      await message.delete().catch(() => {});
      const reason = 'Honeypot: posted in the do-not-post channel';
      ctx.stat?.('honeypot');
      let done;
      try {
        if (hp.action === 'timeout') {
          await member.timeout((hp.timeoutMinutes ?? 1440) * 60e3, reason);
          done = `timed out for ${hp.timeoutMinutes ?? 1440} minutes`;
        } else if (hp.action === 'kick') {
          await member.kick(reason);
          done = 'kicked';
        } else {
          await member.ban({ reason, deleteMessageSeconds: 3600 }); // also clears their spam from the last hour
          done = 'banned (their messages from the last hour were removed)';
        }
      } catch (err) {
        done = `**not punished**: ${err.message}`;
      }
      await ctx.log(guild, config.channels.automodLog, ctx.card({
        kind: 'danger', title: '🍯 Honeypot triggered', author: member.user,
        summary: `<@${member.id}> posted in <#${message.channelId}> and was ${done}.`,
        details: [`💬 **Message:** ${(message.content || '*(no text)*').slice(0, 500)}`],
        footer: `User ID ${member.id}`,
      }));
    } catch (err) {
      console.warn(`[honeypot] ${err.message}`);
    }
  });

  // ---------- anti-nuke: one account deleting or banning too much, too fast ----------

  const an = ctx.live(() => config.antinuke ?? {}); // per server
  const nukeTrackers = new Map(); // one per server, so actions in different servers never add up
  const trackerFor = (guildId) => {
    if (!nukeTrackers.has(guildId)) nukeTrackers.set(guildId, new NukeTracker(an.limits));
    return nukeTrackers.get(guildId);
  };
  const dangerousBits = DANGEROUS_PERMS.map((n) => P[n]).filter((b) => typeof b === 'bigint');
  const roleBits = (role) => {
    try { return role.permissions?.bitfield ?? BigInt(role._permissions ?? 0); } catch { return 0n; }
  };
  const isDangerous = (role) => dangerousBits.some((b) => (roleBits(role) & b) === b);

  async function stripRoles(guild, member) {
    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    const myTop = me ? ctx.highestPosition(me) : 0;
    const removed = [];
    const blocked = [];
    for (const role of member.roles.cache.values()) {
      if (!isDangerous(role)) continue;
      if (role.position >= myTop) { blocked.push(role); continue; }
      try {
        await member.roles.remove(role.id);
        removed.push(role);
      } catch {
        blocked.push(role);
      }
    }
    return { removed, blocked };
  }

  client.on(Events.GuildAuditLogEntryCreate, async (entry) => {
    if (!an.enabled || !entry.guildId || !entry.userId) return;
    const kind = NUKE_ACTIONS[entry.actionType];
    if (!kind || entry.userId === client.user.id) return; // the bot's own moderation doesn't count
    const guild = client.guilds.get(entry.guildId);
    if (!guild || entry.userId === guild.ownerId) return; // the owner can't be stopped anyway
    if ((an.trustedUserIds ?? []).includes(entry.userId)) return;

    const hit = trackerFor(entry.guildId).record(entry.userId, kind);
    if (!hit) return;
    ctx.stat?.('antinuke');
    try {
      const member = await guild.members.resolve(entry.userId).catch(() => null);
      if (!member) return;
      const { removed, blocked } = await stripRoles(guild, member);
      const details = [
        `📈 **${hit.count} ${NICE[kind]}** in under ${hit.seconds}s`,
        removed.length && `✂️ **Roles removed:** ${removed.map((r) => `<@&${r.id}>`).join(', ')}`,
        blocked.length && `⚠️ **Couldn't remove:** ${blocked.map((r) => `<@&${r.id}>`).join(', ')} (above the Bot role). Remove these by hand now.`,
        !removed.length && !blocked.length && 'They have no dangerous roles to remove.',
        '🔍 If this was on purpose, give the roles back. If not, their account may be hacked.',
      ].filter(Boolean);
      await ctx.log(guild, config.channels.automodLog, ctx.card({
        kind: 'danger', title: '🛡️ Anti-nuke triggered', author: member.user,
        summary: `<@${member.id}> did a lot of damage very quickly.`, details, footer: `User ID ${member.id}`,
      }), ownerPing(guild));
    } catch (err) {
      console.warn(`[antinuke] ${err.message}`);
    }
  });
}
