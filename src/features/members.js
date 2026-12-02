// Joins and leaves: auto-role, welcome/goodbye, raid alerts, new-account flags and invite tracking.
import { Events } from '@fluxerjs/core';
import { formatWelcome } from '../welcome.js';
import { auditShowsRemoval } from '../removals.js';
import { JoinTracker, accountAgeDays, formatAge } from '../raid.js';
import { renderWelcomeCard, avatarDataUri } from '../welcomecard.js';

export function setupMembers(ctx) {
  const { client, config } = ctx;
  // One join counter per server, created with that server's raid limits.
  const raidTrackers = new Map();
  const raidFor = (guildId) => {
    if (!config.raid?.enabled) return null;
    const key = `${guildId}:${config.raid.joins}/${config.raid.perSeconds}`;
    if (!raidTrackers.has(key)) raidTrackers.set(key, new JoinTracker(config.raid));
    return raidTrackers.get(key);
  };

  // ---------- invite tracking: which invite did a new member use? ----------
  const inviteUses = new Map(); // guildId -> Map(code -> uses)
  let invitesWarned = false;

  async function snapshotInvites(guild) {
    try {
      const invites = await guild.fetchInvites();
      inviteUses.set(guild.id, new Map(invites.map((i) => [i.code, { uses: i.uses ?? 0, inviter: i.inviter }])));
      return invites;
    } catch (err) {
      if (!invitesWarned) {
        invitesWarned = true;
        console.warn(`[invites] can't list invites (${err.message}); join logs won't show which invite was used.`);
      }
      return null;
    }
  }

  /** Compares invite use counts before and after a join to find the one that was used. */
  async function findUsedInvite(guild) {
    const before = inviteUses.get(guild.id);
    const after = await snapshotInvites(guild);
    if (!before || !after) return null;
    const used = after.find((i) => (i.uses ?? 0) > (before.get(i.code)?.uses ?? 0));
    if (used) return `[${used.code}](${ctx.inviteBase}/${used.code})${used.inviter ? ` by <@${used.inviter.id}>` : ''}`;
    // An invite that hit its max uses disappears from the list.
    const vanished = [...before.keys()].find((code) => !after.some((i) => i.code === code));
    return vanished ? `\`${vanished}\` (now used up)` : null;
  }

  client.on(Events.InviteCreate, (invite) => {
    const gid = invite.guildSnapshot?.id;
    if (gid && inviteUses.has(gid)) inviteUses.get(gid).set(invite.code, { uses: invite.uses ?? 0, inviter: invite.inviter });
  });

  // ---------- joins ----------

  async function giveMemberRole(member) {
    const role = ctx.findRole(member.guild, config.roles.member);
    if (!role) return console.warn(`[autoRole] role "${config.roles.member}" not found`);
    try {
      await member.roles.add(role.id);
      return role.name;
    } catch (err) {
      console.warn(`[autoRole] could not give ${role.name} to ${member.user.username}: ${err.message}`);
      return null;
    }
  }

  async function sendWelcome(member) {
    const { guild } = member;
    const channel = ctx.findChannel(guild, config.welcome.channel);
    if (!channel) return console.warn(`[welcome] channel ${config.welcome.channel} not found`);
    const text = formatWelcome(config.welcome.message, {
      userId: member.id, username: member.user.username, server: guild.name,
      count: guild.memberCount, rulesChannelId: ctx.findChannel(guild, config.welcome.rulesChannel)?.id,
    });
    // Attach a welcome image card when enabled; any problem with the image falls back to text only.
    let files;
    if (config.welcome.card) {
      try {
        const avatar = await avatarDataUri(member.user.displayAvatarURL?.({ extension: 'png', size: 256 }));
        const png = renderWelcomeCard({ username: member.user.globalName || member.user.username, serverName: guild.name, memberCount: guild.memberCount, avatar });
        files = [{ name: 'welcome.png', data: png }];
      } catch (err) {
        console.warn(`[welcome card] ${err.message}`);
      }
    }
    try {
      await client.channels.send(channel.id, files ? { content: text, files } : text);
    } catch (err) {
      console.warn(`[welcome] ${err.message}`);
      if (files) await client.channels.send(channel.id, text).catch(() => {}); // retry without the image
    }
  }

  ctx.command({
    name: 'welcomepreview', category: 'Setup', perm: ctx.PermissionFlags.ManageGuild, usage: 'welcomepreview',
    description: 'post your own welcome card here to check how it looks',
    run: async ({ message, guild, moderator }) => {
      const avatar = await avatarDataUri(moderator.user.displayAvatarURL?.({ extension: 'png', size: 256 }));
      const png = renderWelcomeCard({ username: moderator.user.globalName || moderator.user.username, serverName: guild.name, memberCount: guild.memberCount, avatar });
      await client.channels.send(message.channelId, { content: '🖼️ Welcome card preview:', files: [{ name: 'welcome.png', data: png }] });
    },
  });

  /** For someone rejoining: a one-line summary of their past cases, so staff see it right away. */
  function pastRecord(guildId, userId) {
    const past = ctx.cases?.forUser(guildId, userId) ?? [];
    if (!past.length) return null;
    const counts = {};
    for (const c of past) counts[c.type] = (counts[c.type] ?? 0) + 1;
    const last = past.at(-1);
    const summary = Object.entries(counts).map(([type, n]) => `${n} ${type}${n > 1 ? 's' : ''}`).join(', ');
    return `📂 **Past record:** ${summary} · last: \`#${last.id}\` ${last.type} on ${last.at.slice(0, 10)} (${last.reason.slice(0, 80)}) · \`${config.prefix}history <@${userId}>\``;
  }
  ctx.pastRecord = pastRecord;

  client.on(Events.GuildMemberAdd, async (member) => {
    if (member.user.bot) return;
    ctx.stat?.('join');
    const { guild } = member;
    const ageDays = accountAgeDays(member.id);
    const isNew = config.newAccountDays && ageDays < config.newAccountDays;

    const [roleResult, , inviteResult] = await Promise.allSettled([
      config.autoRole && !config.verification?.enabled ? giveMemberRole(member) : null, // with verification on, the ✅ panel gives it
      config.welcome?.enabled ? sendWelcome(member) : null,
      findUsedInvite(guild),
    ]);

    const avatar = member.user.displayAvatarURL?.({ size: 128 });
    await ctx.log(guild, ctx.logRouted?.(guild, 'members', config.channels.modLog) ?? config.channels.modLog, ctx.card({
      kind: isNew ? 'update' : 'create', title: '📥 Member joined', author: member.user, thumbnail: avatar,
      summary: `<@${member.id}> joined the server. They're member **#${guild.memberCount ?? '?'}**.`,
      details: [
        `${isNew ? '⚠️' : '🗓️'} **Account age:** ${formatAge(ageDays)}${isNew ? ' (new account)' : ''}`,
        roleResult.value && `🎭 **Role given:** ${roleResult.value}`,
        inviteResult.value && `📨 **Invite:** ${inviteResult.value}`,
        pastRecord(guild.id, member.id),
      ].filter(Boolean),
      footer: `User ID ${member.id}`,
    }));

    if (isNew) {
      await ctx.log(guild, config.channels.automodLog, ctx.card({
        kind: 'update', title: '🆕 New account joined', author: member.user,
        summary: `<@${member.id}>'s account is only **${formatAge(ageDays)}** old.`,
        details: [`Accounts younger than ${config.newAccountDays} days are often alts or raid accounts. Keep an eye on them.`],
        footer: `User ID ${member.id}`,
      }));
    }

    const burst = raidFor(guild.id)?.record();
    if (burst) {
      ctx.stat?.('raid');
      const modRole = ctx.findRole(guild, 'Moderator');
      const raidMode = await ctx.startRaidMode?.(guild).catch((e) => `⚠️ Couldn't start raid mode: ${e.message}`);
      await ctx.log(guild, config.channels.automodLog, ctx.card({
        kind: 'danger', title: '🚨 Possible raid',
        summary: `**${burst} people** joined in the last ${config.raid.perSeconds} seconds.`,
        details: [raidMode, '• Consider pausing invites: **Community settings → Invites → Pause invites**', '• Check the recent joins in the log for new accounts'].filter(Boolean),
      }), modRole ? `<@&${modRole.id}>` : undefined);
    }
  });

  // ---------- leaves ----------

  async function auditSaysRemoved(guild, userId) {
    try {
      const load = () => guild.fetchAuditLogs({ limit: 20 });
      const { entries } = await (ctx.auditCache ? ctx.auditCache.get(`audit:${guild.id}`, load) : load());
      return auditShowsRemoval(entries, userId);
    } catch {
      return false;
    }
  }

  // Kicks and bans arrive live through the activity log, so they're known before the leave event.
  client.on(Events.GuildAuditLogEntryCreate, (entry) => {
    if ((entry.actionType === 20 || entry.actionType === 22) && entry.targetId) ctx.removals.mark(entry.targetId);
  });
  client.on(Events.GuildBanAdd, (ban) => ctx.removals.mark(ban.user.id));

  client.on(Events.GuildMemberRemove, async (member) => {
    if (member.user?.bot) return;
    ctx.stat?.('leave');
    await new Promise((r) => setTimeout(r, 2000)); // let the ban/kick events arrive first
    const removed = ctx.removals.take(member.id) || (await auditSaysRemoved(member.guild, member.id));

    await ctx.log(member.guild, ctx.logRouted?.(member.guild, 'members', config.channels.modLog) ?? config.channels.modLog, ctx.card({
      kind: removed ? 'delete' : 'message', title: removed ? '📤 Member removed' : '📤 Member left', author: member.user,
      summary: removed
        ? `**${member.user.username}** was kicked or banned. No goodbye was posted.`
        : `**${member.user.username}** left the server. We're now **${member.guild.memberCount ?? '?'}** members.`,
      footer: `User ID ${member.id}`,
    }));
    if (config.goodbye?.enabled && !removed) {
      const channel = ctx.findChannel(member.guild, config.goodbye.channel);
      if (channel) {
        const text = formatWelcome(config.goodbye.message, { userId: member.id, username: member.user.username, server: member.guild.name, count: member.guild.memberCount });
        await client.channels.send(channel.id, text).catch((err) => console.warn(`[goodbye] ${err.message}`));
      }
    }
  });

  client.on(Events.Ready, async () => {
    for (const guild of ctx.guildList()) await snapshotInvites(guild);
  });

  setInterval(() => ctx.removals.sweep(), 60e3).unref();
}
