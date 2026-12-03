// Moderation: staff commands, numbered cases, mutes, automod (new + edited messages) and AI review.
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { SpamTracker, checkMessage, parseDuration, formatDuration, formatRemaining } from '../automod.js';
import { WarningStore } from '../store.js';
import { CaseStore, CASE_ICONS, formatHistory } from '../cases.js';
import { JsonFile } from '../jsonfile.js';
import { AiModerator, shouldCheck, meetsSeverity } from '../ai.js';
import { quote } from '../logstyle.js';
import { LinkScanner, keepListFresh } from '../links.js';
import { ladderFrom, stepFor, parsePunishment, describeLadder, describeStep } from '../punish.js';
import { dehoistedName } from '../dehoist.js';

const MAX_TIMEOUT_MS = 28 * 86400e3;
const AI_ICONS = { harassment: '🗯️', hate: '🚫', threat: '⚠️', sexual: '🔞', self_harm: '💙', scam: '🎣', other: '❓' };

export function setupModeration(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const warnings = new WarningStore(join(ctx.dataDir, 'warnings.json'), { expireDays: config.warnings.expireDays ?? 0 });
  // Read the expiry from the current server's settings each time, so `!set warnexpiry 90` works per server.
  Object.defineProperty(warnings, 'expireDays', { get: () => Number(config.warnings?.expireDays ?? 0) || 0, set: () => {} });
  const cases = new CaseStore(join(ctx.dataDir, 'cases.json'));
  const mutes = new JsonFile(join(ctx.dataDir, 'mutes.json'), {}); // "guildId:userId" -> unmute time (ms) or null
  // One spam counter per server (and per spam-limit setting, so !set changes take effect).
  const trackers = new Map();
  const trackerFor = (guildId) => {
    const key = `${guildId}:${JSON.stringify(config.automod.spam)}`;
    if (!trackers.has(key)) trackers.set(key, new SpamTracker(config.automod.spam));
    return trackers.get(key);
  };
  ctx.cases = cases;
  ctx.warnings = warnings;


  const CASE_KIND = {
    warn: 'update', timeout: 'mod', untimeout: 'create',
    mute: 'mod', unmute: 'create', kick: 'delete',
    ban: 'danger', unban: 'create', note: 'info', softban: 'delete',
  };

  /** Records a case and posts it to #logs as a tidy card. */
  async function recordCase(guild, { target, userId, type, moderator, reason, duration, title }) {
    const uid = target?.id ?? userId;
    const c = cases.add(guild.id, { userId: uid, type, moderatorId: moderator?.id ?? client.user.id, reason, duration });
    const user = target?.user ?? (await ctx.resolveUser(guild, uid));
    const actor = moderator?.user ?? moderator ?? client.user;
    const warningDays = warnings.expireDays;
    const shownDuration = duration ?? (type === 'warn' ? (warningDays > 0 ? `${warningDays} ${warningDays === 1 ? 'day' : 'days'}` : 'Permanent') : null);
    const summary = [
      `> **User:** <@${uid}>`,
      `> **Reason:** ${c.reason.split('\n').join('\n> ')}`,
      shownDuration && `> **Duration:** ${shownDuration}`,
    ].filter(Boolean).join('\n');
    const card = ctx.card({
      kind: CASE_KIND[type] ?? 'mod',
      title: `${type === 'warn' ? 'Warn' : title} · Case #${c.id}`,
      thumbnail: user?.displayAvatarURL?.({ size: 128 }),
      summary,
      details: type === 'warn' ? [title] : [],
    }).setFooter({
      text: actor?.username ?? actor?.globalName ?? (moderator ? moderator.id : 'Outpost Head Bot'),
      iconURL: actor?.displayAvatarURL?.({ size: 64 }),
    });
    await ctx.log(guild, config.channels.modLog, card);
    return c;
  }
  ctx.recordCase = recordCase;

  // ---------- mutes (Muted role, optional duration, survives restarts) ----------

  const muteTimers = new Map();
  function scheduleUnmute(guild, userId, until) {
    const key = `${guild.id}:${userId}`;
    clearTimeout(muteTimers.get(key));
    if (!until) return;
    // setTimeout can't wait longer than ~24.8 days, so re-check in chunks.
    const delay = Math.min(Math.max(until - Date.now(), 0), 2 ** 31 - 1);
    muteTimers.set(key, setTimeout(async () => {
      if (Date.now() < until) return scheduleUnmute(guild, userId, until);
      await ctx.withGuild(guild, () => unmute(guild, userId, null, 'Mute expired')).catch((e) => console.warn(`[mute] auto-unmute failed: ${e.message}`));
    }, delay));
  }

  async function unmute(guild, userId, moderator, reason) {
    const key = `${guild.id}:${userId}`;
    clearTimeout(muteTimers.get(key));
    const role = ctx.findRole(guild, config.roles.muted);
    const member = await guild.members.resolve(userId).catch(() => null);
    // An automatic unmute right after a restart can run before the server's roles have loaded. Keep the record
    // and try again in a minute, rather than forgetting the mute while the member still has the role.
    if (!role && !moderator && key in mutes.data && !(guild.roles?.size > 0)) {
      scheduleUnmute(guild, userId, Date.now() + 60e3);
      return member;
    }
    if (member && role && member.roles.has(role.id)) await member.roles.remove(role.id);
    delete mutes.data[key];
    mutes.save();
    await recordCase(guild, { target: member, userId, type: 'unmute', moderator, reason, title: 'Member unmuted', color: 'info' });
    return member;
  }

  // ---------- temporary bans ----------

  const MAX_TEMPBAN_MS = 365 * 864e5;
  const tempbans = new JsonFile(join(ctx.dataDir, 'tempbans.json'), {}); // "guildId:userId" -> unban time (ms)
  const unbanTimers = new Map();
  /** For !whois: running mute (until ms, or null = until unmuted) and temp-ban end, if any. */
  ctx.punishmentState = (guildId, userId) => {
    const key = `${guildId}:${userId}`;
    return { muted: key in mutes.data, mutedUntil: mutes.data[key] ?? null, tempbanUntil: tempbans.data[key] ?? null };
  };

  function scheduleUnban(guild, userId, until) {
    const key = `${guild.id}:${userId}`;
    clearTimeout(unbanTimers.get(key));
    const delay = Math.min(Math.max(until - Date.now(), 0), 2 ** 31 - 1); // setTimeout's ~24.8 day limit
    unbanTimers.set(key, setTimeout(() => {
      if (Date.now() < until) return scheduleUnban(guild, userId, until);
      ctx.withGuild(guild, () => expireTempBan(guild, userId)).catch((e) => console.warn(`[tempban] auto-unban failed: ${e.message}`));
    }, delay));
    unbanTimers.get(key).unref?.();
  }

  async function expireTempBan(guild, userId) {
    const key = `${guild.id}:${userId}`;
    if (!(key in tempbans.data)) return; // unbanned some other way in the meantime
    try {
      await guild.unban(userId, 'Temporary ban ended');
    } catch (err) {
      // Already unbanned by hand in the server settings: nothing left to do but tidy up.
      if (!/unknown ban|not banned|404/i.test(err.message)) throw err;
    }
    ctx.clearTempBan(guild.id, userId);
    await recordCase(guild, { userId, type: 'unban', moderator: null, reason: 'Temporary ban ended', title: 'Temporary ban ended' });
    const invite = config.appeals?.inviteUrl ? `\nYou can rejoin here: ${config.appeals.inviteUrl}` : '';
    const user = await client.users.resolve(userId).catch(() => null);
    await user?.send(`✅ Your temporary ban from **${guild.name}** has ended.${invite}`).catch(() => {});
  }

  /** Forgets a temporary ban (manual unban, accepted appeal, or it ran out). */
  ctx.clearTempBan = (guildId, userId) => {
    const key = `${guildId}:${userId}`;
    clearTimeout(unbanTimers.get(key));
    unbanTimers.delete(key);
    if (key in tempbans.data) {
      delete tempbans.data[key];
      tempbans.save();
    }
  };
  ctx.expireTempBan = expireTempBan;

  // ---------- mute evasion: leaving and rejoining doesn't clear a mute or timeout ----------

  // "guildId:userId" -> timeout end (ms), saved when a timed-out member leaves.
  const leftTimedOut = new JsonFile(join(ctx.dataDir, 'evasion.json'), {});
  const untilMs = (v) => (v ? new Date(v).getTime() : 0);

  /**
   * Keeps the record of who is muted / timed out up to date while they're still here. When someone
   * leaves, Outpost may only send a partial member with no roles or timeout, so the record has to
   * exist before then. Mutes given with !mute are already recorded; this catches ones given by hand.
   */
  function notePunishment(member, { roleChanged = true } = {}) {
    if (!member?.guild || member.partial || member.user?.bot) return;
    const key = `${member.guild.id}:${member.id}`;
    const role = ctx.findRole(member.guild, config.roles.muted);
    const hasRole = !!(role && member.roles?.cache?.has?.(role.id));
    if (hasRole && !(key in mutes.data)) {
      mutes.data[key] = null; // muted by hand: keep it until someone unmutes them
      mutes.save();
    } else if (!hasRole && roleChanged && key in mutes.data && role) {
      delete mutes.data[key]; // unmuted by hand
      mutes.save();
    }
    const end = untilMs(member.communicationDisabledUntil);
    if (end > Date.now() && leftTimedOut.data[key] !== end) {
      leftTimedOut.data[key] = end;
      leftTimedOut.save();
    } else if (end <= Date.now() && key in leftTimedOut.data) {
      delete leftTimedOut.data[key]; // timeout ended or removed
      leftTimedOut.save();
    }
  }
  ctx.notePunishment = notePunishment;

  client.on(Events.GuildMemberUpdate, (_old, member) => {
    notePunishment(member ?? _old);
    dehoist(member ?? _old);
  });

  /** Renames members whose name starts with symbols to sit at the top of the list (automod.dehoist). */
  async function dehoist(member) {
    if (!config.automod?.dehoist || !member?.guild || member.partial || member.user?.bot || ctx.isExempt(member)) return;
    const shown = member.nick || member.user?.globalName || member.user?.username;
    const fixed = dehoistedName(shown);
    if (!fixed) return;
    await member.edit({ nick: fixed }).catch((e) => console.warn(`[dehoist] ${e.message} (the bot needs Manage nicknames)`));
  }
  ctx.dehoist = dehoist;
  client.on(Events.GuildMemberAdd, (member) => dehoist(member));
  client.on(Events.GuildMemberRemove, (member) => notePunishment(member, { roleChanged: false }));
  client.on(Events.Ready, async () => {
    // Catch up on anyone muted or timed out while the bot was offline.
    for (const guild of ctx.guildList()) {
      const all = await guild.members.fetch?.({ limit: 1000 }).catch(() => null);
      ctx.withGuild(guild, () => { for (const m of all?.values?.() ?? []) notePunishment(m, { roleChanged: false }); });
    }
  });

  client.on(Events.GuildMemberAdd, async (member) => {
    if (member.user?.bot) return;
    const { guild } = member;
    const key = `${guild.id}:${member.id}`;
    const restored = [];
    try {
      if (key in mutes.data) {
        const until = mutes.data[key];
        const role = ctx.findRole(guild, config.roles.muted);
        if (until && until <= Date.now()) {
          delete mutes.data[key]; // ran out while they were away
          mutes.save();
        } else if (role) {
          await member.roles.add(role.id);
          scheduleUnmute(guild, member.id, until);
          restored.push(`🤐 **Muted** role ${until ? `until ${new Date(until).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}` : '(until unmuted)'}`);
        }
      }
      const timeoutEnd = leftTimedOut.data[key];
      if (timeoutEnd) {
        delete leftTimedOut.data[key];
        leftTimedOut.save();
        const left = timeoutEnd - Date.now();
        // Some servers keep the timeout across a rejoin by themselves; only re-apply if it's gone.
        if (left > 5000 && untilMs(member.communicationDisabledUntil) < timeoutEnd - 5000) {
          await member.timeout(left, 'Rejoined during a timeout');
          restored.push(`🔇 **Timeout** for the remaining ${formatRemaining(left)}`);
        }
      }
    } catch (err) {
      restored.push(`⚠️ Couldn't restore everything: ${err.message}`);
    }
    if (!restored.length) return;
    ctx.stat?.('evasion');
    await ctx.log(guild, config.channels.automodLog, ctx.card({
      kind: 'danger', title: '🔁 Mute evasion blocked', author: member.user,
      summary: `<@${member.id}> left and rejoined while punished. Restored:`,
      details: restored, footer: `User ID ${member.id}`,
    }));
  });

  // ---------- commands ----------

  const MOD = 'Moderation';

  ctx.command({
    name: 'warn', category: MOD, perm: P.ModerateMembers, needsMember: true, usage: 'warn @user reason', description: 'warn a member',
    run: async ({ message, guild, moderator, target, reason }) => {
      const err = await ctx.canAct(guild, moderator, target, 'moderatable');
      if (err) return message.reply(err);
      const count = warnings.add(guild.id, target.id, { reason, moderatorId: moderator.id });
      const active = warnings.expireDays > 0 ? ' active' : '';
      const c = await recordCase(guild, { target, type: 'warn', moderator, reason, title: `Member warned (${count}${active} total)` });
      await message.reply(`⚠️ Warned **${target.user.username}** (${count}${active} warning${count === 1 ? '' : 's'}, case #${c.id}). Reason: ${reason}`);
      const auto = await escalate(guild, target, count);
      if (auto) await message.reply(`🚩 They reached ${count} warnings, so they got an automatic **${auto}** (see \`${config.prefix}punishments\`).`);
    },
  });

  ctx.command({
    name: 'warnings', category: MOD, perm: P.ModerateMembers, needsMember: true, usage: 'warnings @user', description: "list a member's warnings",
    run: async ({ message, guild, target }) => {
      const list = warnings.list(guild.id, target.id);
      if (!list.length) return message.reply(`${target.user.username} has no warnings.`);
      const activeCount = warnings.active(guild.id, target.id).length;
      const lines = list.map((w, i) => {
        const line = `${i + 1}. ${w.reason} (${w.at.slice(0, 10)})`;
        return warnings.isExpired(w) ? `~~${line}~~ *expired*` : line;
      });
      const note = warnings.expireDays > 0 ? `\n*Warnings stop counting after ${warnings.expireDays} days.*` : '';
      await message.reply(`**${target.user.username}** has ${activeCount} active warning(s) (${list.length} total):\n${lines.join('\n')}${note}`);
    },
  });

  ctx.command({
    name: 'clearwarns', category: MOD, perm: P.ModerateMembers, needsMember: true, usage: 'clearwarns @user', description: 'remove all warnings',
    run: async ({ message, guild, moderator, target }) => {
      const err = await ctx.canAct(guild, moderator, target, 'moderatable');
      if (err) return message.reply(err);
      const removed = warnings.clear(guild.id, target.id);
      await message.reply(`Cleared ${removed} warning(s) for **${target.user.username}**.`);
      await ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'create', title: '🧽 Warnings cleared', author: target.user,
        summary: `<@${moderator.id}> cleared **${removed}** warning${removed === 1 ? '' : 's'} for <@${target.id}>.`,
        footer: `User ID ${target.id}`,
      }));
    },
  });

  ctx.command({
    name: 'history', category: MOD, perm: P.ModerateMembers, usage: 'history @user', description: "a member's full case record",
    run: async ({ message, guild, args }) => {
      const id = ctx.targetId(message, args[0]);
      if (!id) return message.reply(`Usage: \`${config.prefix}history @user\` (a user ID works for people who left)`);
      const list = cases.forUser(guild.id, id);
      if (!list.length) return message.reply('No cases on record for that user.');
      const lines = formatHistory(list);
      const more = list.length > lines.length ? `\n…and ${list.length - lines.length} older` : '';
      await message.reply(`**${list.length} case(s) for <@${id}>:**\n${lines.join('\n')}${more}`);
    },
  });

  ctx.command({
    name: 'case', category: MOD, perm: P.ModerateMembers, usage: 'case 12', description: 'show one case',
    run: async ({ message, guild, args }) => {
      const c = cases.get(guild.id, Number(String(args[0] ?? '').replace('#', '')));
      if (!c) return message.reply('No case with that number.');
      await message.reply({ embeds: [ctx.embed(c.type in { kick: 1, ban: 1 } ? c.type : 'info', `${CASE_ICONS[c.type] ?? ''} Case #${c.id}: ${c.type}`, [
        ['Member', `<@${c.userId}>`], ['Moderator', `<@${c.moderatorId}>`], c.duration && ['Duration', c.duration],
        ['Date', c.at.slice(0, 16).replace('T', ' ') + ' UTC'], ['Reason', c.reason],
        c.edits?.length && ['Edited', c.edits.map((e) => `<@${e.by}> on ${e.at.slice(0, 10)} (was: ${e.old.slice(0, 150)})`).join('\n')],
      ])] });
    },
  });

  ctx.command({
    name: 'note', category: MOD, perm: P.ModerateMembers, usage: 'note @user text', description: 'add a staff-only note to a member\'s record (no punishment)',
    run: async ({ message, guild, moderator, args }) => {
      const id = ctx.targetId(message, args[0]);
      const text = args.slice(1).join(' ').trim();
      if (!id || !text) return message.reply(`Usage: \`${config.prefix}note @user text\` (a user ID works for people who left)`);
      const c = await recordCase(guild, { userId: id, type: 'note', moderator, reason: text, title: 'Staff note added' });
      await message.reply(`📌 Note added to <@${id}>'s record (case #${c.id}). They were not told.`);
    },
  });

  ctx.command({
    name: 'reason', category: MOD, perm: P.ModerateMembers, usage: 'reason 12 new reason', description: 'change the reason on a case',
    run: async ({ message, guild, moderator, args }) => {
      const id = Number(String(args[0] ?? '').replace('#', ''));
      const text = args.slice(1).join(' ').trim();
      if (!id || !text) return message.reply(`Usage: \`${config.prefix}reason 12 new reason\``);
      const existing = cases.get(guild.id, id);
      if (!existing) return message.reply('No case with that number.');
      // Mods can fix their own cases; changing someone else's needs Manage server.
      if (existing.moderatorId !== moderator.id && !ctx.hasPerm(moderator, P.ManageGuild)) {
        return message.reply(`Case #${id} was made by <@${existing.moderatorId}>. Only they (or someone with Manage server) can change it.`);
      }
      const { old } = cases.editReason(guild.id, id, text, moderator.id);
      await ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'update', title: `✏️ Case #${id} reason changed`, author: moderator.user,
        summary: `<@${moderator.id}> edited case #${id} (${existing.type} on <@${existing.userId}>).`,
        details: [`**Before**\n${old.slice(0, 800)}`, `**After**\n${text.slice(0, 800)}`],
        footer: `Case #${id} · User ID ${existing.userId}`,
      }));
      await message.reply(`✏️ Updated the reason on case #${id}.`);
    },
  });

  ctx.command({
    name: 'timeout', category: MOD, perm: P.ModerateMembers, needsMember: true, usage: 'timeout @user 10m reason', description: 'time out (s/m/h/d, max 28d)',
    run: async ({ message, guild, moderator, target, args }) => {
      const ms = parseDuration(args[1]);
      if (!ms || ms > MAX_TIMEOUT_MS) return message.reply('Give a duration like `10m`, `2h` or `1d` (max 28d).');
      const reason = args.slice(2).join(' ') || 'No reason given';
      const err = await ctx.canAct(guild, moderator, target, 'moderatable');
      if (err) return message.reply(err);
      await target.timeout(ms, reason);
      const c = await recordCase(guild, { target, type: 'timeout', moderator, reason, duration: formatDuration(ms), title: 'Member timed out' });
      await message.reply(`🔇 Timed out **${target.user.username}** for ${formatDuration(ms)} (case #${c.id}). Reason: ${reason}`);
    },
  });

  ctx.command({
    name: 'untimeout', category: MOD, perm: P.ModerateMembers, needsMember: true, usage: 'untimeout @user', description: 'end a timeout',
    run: async ({ message, guild, moderator, target }) => {
      const err = await ctx.canAct(guild, moderator, target, 'moderatable');
      if (err) return message.reply(err);
      await target.timeout(null);
      await recordCase(guild, { target, type: 'untimeout', moderator, reason: 'Timeout ended early', title: 'Timeout removed', color: 'info' });
      await message.reply(`🔊 Ended the timeout for **${target.user.username}**.`);
    },
  });

  ctx.command({
    name: 'mute', category: MOD, perm: P.ManageRoles, needsMember: true, usage: 'mute @user [10m] reason', description: 'give the Muted role (optional duration)',
    run: async ({ message, guild, moderator, target, args }) => {
      const role = ctx.findRole(guild, config.roles.muted);
      if (!role) return message.reply(`There's no "${config.roles.muted}" role.`);
      const err = await ctx.canAct(guild, moderator, target, 'roleManageable');
      if (err) return message.reply(err);
      const ms = parseDuration(args[1]);
      const reason = args.slice(ms ? 2 : 1).join(' ') || 'No reason given';
      await target.roles.add(role.id);
      const until = ms ? Date.now() + ms : null;
      mutes.data[`${guild.id}:${target.id}`] = until;
      mutes.save();
      scheduleUnmute(guild, target.id, until);
      const c = await recordCase(guild, { target, type: 'mute', moderator, reason, duration: ms ? formatDuration(ms) : 'until unmuted', title: 'Member muted', color: 'timeout' });
      await message.reply(`🤐 Muted **${target.user.username}** ${ms ? `for ${formatDuration(ms)}` : 'until unmuted'} (case #${c.id}). Reason: ${reason}`);
    },
  });

  ctx.command({
    name: 'unmute', category: MOD, perm: P.ManageRoles, needsMember: true, usage: 'unmute @user', description: 'remove the Muted role',
    run: async ({ message, guild, moderator, target }) => {
      const err = await ctx.canAct(guild, moderator, target, 'roleManageable');
      if (err) return message.reply(err);
      await unmute(guild, target.id, moderator, 'Unmuted by a moderator');
      await message.reply(`🗣️ Unmuted **${target.user.username}**.`);
    },
  });

  ctx.command({
    name: 'kick', category: MOD, perm: P.KickMembers, needsMember: true, usage: 'kick @user reason', description: 'kick a member',
    run: async ({ message, guild, moderator, target, reason }) => {
      const err = await ctx.canAct(guild, moderator, target, 'kickable');
      if (err) return message.reply(err);
      ctx.removals.mark(target.id);
      await target.kick(reason);
      const c = await recordCase(guild, { target, type: 'kick', moderator, reason, title: 'Member kicked' });
      await message.reply(`👢 Kicked **${target.user.username}** (case #${c.id}). Reason: ${reason}`);
    },
  });

  ctx.command({
    name: 'softban', category: MOD, perm: P.BanMembers, needsMember: true, usage: 'softban @user reason',
    description: 'kick and delete their messages from the last day (they can rejoin)',
    run: async ({ message, guild, moderator, target, reason }) => {
      const err = await ctx.canAct(guild, moderator, target, 'bannable');
      if (err) return message.reply(err);
      ctx.removals.mark(target.id);
      await target.ban({ reason: `Softban: ${reason}`, deleteMessageSeconds: 86400 });
      await guild.unban(target.id, 'Softban: unbanned straight away');
      const c = await recordCase(guild, { target, type: 'softban', moderator, reason, title: 'Member softbanned' });
      await message.reply(`🧹 Softbanned **${target.user.username}**: removed and their last day of messages deleted. They can rejoin (case #${c.id}).`);
    },
  });

  ctx.command({
    name: 'ban', category: MOD, perm: P.BanMembers, needsMember: true, usage: 'ban @user [7d] reason', description: 'ban a member (optional duration: they are unbanned automatically)',
    run: async ({ message, guild, moderator, target, args }) => {
      const err = await ctx.canAct(guild, moderator, target, 'bannable');
      if (err) return message.reply(err);
      const ms = parseDuration(args[1]);
      if (ms && ms > MAX_TEMPBAN_MS) return message.reply('Temporary bans can be at most 365 days. Leave out the duration for a permanent ban.');
      const reason = args.slice(ms ? 2 : 1).join(' ') || 'No reason given';
      const length = ms ? formatDuration(ms) : null;
      ctx.removals.mark(target.id);
      await ctx.notifyBan?.(target.user, guild, reason, length); // DM first: after the ban we may not reach them
      // banDurationSeconds: Outpost lifts the ban itself even if the bot is offline; our timer still logs it.
      await target.ban({ reason: length ? `${reason} (${length})` : reason, deleteMessageSeconds: 86400, ...(ms ? { banDurationSeconds: Math.round(ms / 1000) } : {}) });
      if (ms) {
        const until = Date.now() + ms;
        tempbans.data[`${guild.id}:${target.id}`] = until;
        tempbans.save();
        scheduleUnban(guild, target.id, until);
      }
      const c = await recordCase(guild, { target, type: 'ban', moderator, reason, duration: length ?? 'permanent', title: length ? `Member banned for ${length}` : 'Member banned' });
      await message.reply(`🔨 Banned **${target.user.username}** ${length ? `for **${length}**` : 'permanently'} and removed their messages from the last day (case #${c.id}). Reason: ${reason}`);
    },
  });

  ctx.command({
    name: 'tempbans', category: MOD, perm: P.BanMembers, usage: 'tempbans', description: 'list temporary bans and when they end',
    run: async ({ message, guild }) => {
      const list = Object.entries(tempbans.data).filter(([k]) => k.startsWith(`${guild.id}:`)).sort((a, b) => a[1] - b[1]);
      if (!list.length) return message.reply('No temporary bans running.');
      const when = (t) => new Date(t).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
      await message.reply(`**${list.length} temporary ban(s):**\n${list.map(([k, t]) => `<@${k.split(':')[1]}> until ${when(t)} (${formatRemaining(t - Date.now())} left)`).join('\n')}`);
    },
  });

  ctx.command({
    name: 'unban', category: MOD, perm: P.BanMembers, usage: 'unban userID', description: 'unban by user ID',
    run: async ({ message, guild, moderator, args }) => {
      const id = ctx.targetId(message, args[0]);
      if (!id) return message.reply('Give the user ID to unban.');
      await guild.unban(id, `Unbanned by ${moderator.user.username}`);
      ctx.clearTempBan(guild.id, id);
      const c = await recordCase(guild, { userId: id, type: 'unban', moderator, reason: args.slice(1).join(' '), title: 'Member unbanned', color: 'good' });
      await message.reply(`✅ Unbanned user \`${id}\` (case #${c.id}).`);
    },
  });

  ctx.command({
    name: 'purge', category: MOD, perm: P.ManageMessages, usage: 'purge 20', description: 'delete the last 2-100 messages here',
    run: async ({ message, guild, moderator, args }) => {
      const count = Number(args[0]);
      if (!Number.isInteger(count) || count < 2 || count > 100) return message.reply('Give a number from 2 to 100.');
      const channel = message.channel ?? (await message.resolveChannel());
      ctx.markBotDeleted(message.id);
      await message.delete().catch(() => {});
      ctx.purging = channel.id; // the bulk-delete event for this channel is skipped by the message logger
      let deleted;
      try {
        deleted = await channel.bulkDelete(count);
      } finally {
        // Cleared even when the delete fails; before, a failed purge left the flag set and that
        // channel's bulk deletes were never logged again.
        setTimeout(() => { if (ctx.purging === channel.id) ctx.purging = null; }, 10e3).unref();
      }
      const note = await client.channels.send(channel.id, `🧹 Deleted ${deleted.length} message(s).`);
      setTimeout(() => note.delete().catch(() => {}), 5000);
      await ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'delete', title: '🧹 Messages purged', author: moderator.user,
        summary: `<@${moderator.id}> deleted **${deleted.length}** messages in <#${channel.id}>.`,
      }));
    },
  });

  /** Automatic penalties when warnings pile up. */
  /** Applies this server's punishment ladder (!punishment) when someone reaches `count` active warnings. */
  async function escalate(guild, target, count) {
    const step = stepFor(ladderFrom(config.warnings), count);
    if (!step) return null;
    const reason = `Reached ${count} warnings`;
    const length = step.ms ? formatDuration(step.ms) : null;
    try {
      if (step.action === 'timeout' && target.moderatable) {
        await target.timeout(step.ms, reason);
        await recordCase(guild, { target, type: 'timeout', reason, duration: length, title: 'Auto-timeout' });
      } else if (step.action === 'mute') {
        const role = ctx.findRole(guild, config.roles.muted);
        if (!role) return null;
        await target.roles.add(role.id);
        const until = step.ms ? Date.now() + step.ms : null;
        mutes.data[`${guild.id}:${target.id}`] = until;
        mutes.save();
        scheduleUnmute(guild, target.id, until);
        await recordCase(guild, { target, type: 'mute', reason, duration: length ?? 'until unmuted', title: 'Auto-mute' });
      } else if (step.action === 'kick' && target.kickable) {
        ctx.removals.mark(target.id);
        await target.kick(reason);
        await recordCase(guild, { target, type: 'kick', reason, title: 'Auto-kick' });
      } else if (step.action === 'ban' && target.bannable) {
        ctx.removals.mark(target.id);
        await ctx.notifyBan?.(target.user, guild, reason, length);
        await target.ban({ reason, ...(step.ms ? { banDurationSeconds: Math.round(step.ms / 1000) } : {}) });
        if (step.ms) {
          tempbans.data[`${guild.id}:${target.id}`] = Date.now() + step.ms;
          tempbans.save();
          scheduleUnban(guild, target.id, Date.now() + step.ms);
        }
        await recordCase(guild, { target, type: 'ban', reason, duration: length ?? 'permanent', title: 'Auto-ban' });
      } else {
        return null; // the bot can't act on them (role too high)
      }
      return describeStep(step);
    } catch (err) {
      console.warn(`[escalate] ${err.message}`);
      return null;
    }
  }

  ctx.command({
    name: 'punishment', category: 'Setup', perm: P.ManageGuild, usage: 'punishment 3 timeout 1h',
    description: 'set what happens at N warnings (timeout/mute/kick/ban/none, optional duration)',
    run: async ({ message, guild, args }) => {
      if (!args.length) return message.reply(`Usage: \`${config.prefix}punishment <warnings> <timeout|mute|kick|ban|none> [duration]\`, e.g. \`${config.prefix}punishment 3 mute 2h\`.\n\n${describeLadder(ladderFrom(config.warnings)).join('\n')}`);
      const parsed = parsePunishment(args);
      if (parsed.error) return message.reply(parsed.error);
      const ladder = { ...ladderFrom(config.warnings) };
      if (parsed.step.action === 'none') delete ladder[parsed.count];
      else ladder[parsed.count] = parsed.step;
      if (!ctx.settings) return message.reply('Per-server settings are not available.');
      ctx.settings.set(guild.id, 'warnings.punishments', ladder, { by: message.author?.id, channelId: message.channelId, source: '!punishment' });
      await message.reply(`✅ Updated. **Punishments in ${guild.name}:**\n${describeLadder(ladder).join('\n')}\n\nWarnings older than ${config.warnings.expireDays || '∞'} days don't count.`);
    },
  });

  ctx.command({
    name: 'punishments', category: 'Moderation', perm: P.ModerateMembers, usage: 'punishments', description: 'what happens automatically at each warning count',
    run: async ({ message, guild }) => {
      await message.reply(`**Punishments in ${guild.name}:**\n${describeLadder(ladderFrom(config.warnings)).join('\n')}\n\nChange with \`${config.prefix}punishment\`.`);
    },
  });

  ctx.command({
    name: 'pardon', category: MOD, perm: P.ModerateMembers, needsMember: true, usage: 'pardon @user [number] reason',
    description: "remove someone's latest warning(s)",
    run: async ({ message, guild, moderator, target, args }) => {
      const err = await ctx.canAct(guild, moderator, target, 'moderatable');
      if (err) return message.reply(err);
      const n = Math.min(50, Math.max(1, Number.parseInt(args[1], 10) || 1));
      const reason = args.slice(Number.parseInt(args[1], 10) ? 2 : 1).join(' ') || 'No reason given';
      const removed = warnings.pardon(guild.id, target.id, n);
      if (!removed) return message.reply(`${target.user.username} has no active warnings to pardon.`);
      await recordCase(guild, { target, type: 'note', moderator, reason: `Pardoned ${removed} warning(s): ${reason}`, title: 'Warnings pardoned' });
      await message.reply(`🕊️ Removed ${removed} warning(s) from **${target.user.username}**. They now have ${warnings.active(guild.id, target.id).length} active.`);
    },
  });

  // ---------- automod ----------

  const ls = config.automod.linkScan ?? {};
  const linkScanner = ls.enabled === false ? null : new LinkScanner({ blocked: ls.blockedDomains, allowed: ls.allowedDomains });
  if (linkScanner) {
    keepListFresh(linkScanner, { url: ls.listUrl, cachePath: join(ctx.dataDir, 'scam-domains.json') })
      .then(() => console.log(`Link scanning on (${linkScanner.size} known scam domains).`));
  }
  ctx.linkScanner = linkScanner;

  async function runAutomod(message, guild, author, { edited = false } = {}) {
    if (!config.automod.enabled || ctx.isExempt(author)) return false;
    if (ctx.inChannelList(guild.channels.get(message.channelId) ?? { id: message.channelId }, config.automod.ignoreChannels, guild)) return false;
    // Edits skip the spam counter: editing isn't sending a new message.
    const tracker = trackerFor(guild.id);
    const scanner = config.automod.linkScan?.enabled === false ? null : linkScanner; // per server
    const hit = checkMessage(message, config.automod, edited ? null : tracker, scanner);
    if (!hit) return false;
    ctx.stat?.('automod');
    ctx.stat?.(`automod:${hit.rule}`);

    if (config.automod.deleteOnViolation) {
      ctx.markBotDeleted(message.id);
      await message.delete(`Automod: ${hit.rule}`).catch(() => {});
    }
    let action = 'Message deleted';
    if (hit.timeout && author.moderatable) {
      const ms = config.automod.spam.timeoutMinutes * 60e3;
      await author.timeout(ms, `Automod: ${hit.rule}`).catch((e) => console.warn(`[automod] timeout failed: ${e.message}`));
      tracker.reset(author.id);
      action = `Deleted + ${config.automod.spam.timeoutMinutes}m timeout`;
      cases.add(guild.id, { userId: author.id, type: 'automod', moderatorId: client.user.id, reason: `${hit.rule}: ${hit.detail}`, duration: `${config.automod.spam.timeoutMinutes}m` });
    }
    const deleted = config.automod.deleteOnViolation;
    const logMsg = await ctx.log(guild, config.channels.automodLog, ctx.card({
      kind: 'automod', title: `🤖 Automod: ${hit.rule}${edited ? ' (edited message)' : ''}`, author: author.user,
      summary: `${deleted ? 'Removed' : 'Flagged'} ${edited ? 'an edited' : 'a'} message from <@${author.id}> in <#${message.channelId}>.${deleted ? '' : ` ${ctx.jumpLink(guild.id, message.channelId, message.id)}`}`,
      details: [`🔎 **Why:** ${hit.detail}`, `⚡ **Action:** ${action}`, quote(message.content), '🎛️ React to act: ⏱️ timeout 1h · 👢 kick · 🔨 ban'],
      footer: `User ID ${author.id}`,
    }));
    await ctx.attachActions?.(logMsg, { guildId: guild.id, targetId: author.id, channelId: message.channelId, messageId: deleted ? undefined : message.id });
    return true;
  }

  // ---------- AI review (report-only) ----------

  let ai = null;
  if (config.ai?.enabled) {
    if (process.env.ANTHROPIC_API_KEY) {
      ai = new AiModerator({ model: config.ai.model, maxChecksPerDay: config.ai.maxChecksPerDay });
      console.log(`AI moderation on (${config.ai.model}, report-only).`);
    } // without a key it stays off; botstatus.js reports that once in #automod-log instead of every restart
  }

  async function aiReview(message, guild, author) {
    if (!shouldCheck(message.content, config.ai.minLength)) return;
    if (ctx.inChannelList(guild.channels.get(message.channelId) ?? { id: message.channelId }, config.automod.ignoreChannels, guild)) return;
    const verdict = await ai.check(message.content);
    if (!verdict?.flagged || !meetsSeverity(verdict.severity, config.ai.reportMinSeverity)) return;
    ctx.stat?.('aiFlag');
    const severity = { low: '🟡 Low', medium: '🟠 Medium', high: '🔴 High' }[verdict.severity] ?? verdict.severity;
    const details = [
      `${AI_ICONS[verdict.category] ?? '❓'} **Category:** ${verdict.category.replace('_', ' ')} · **Severity:** ${severity}`,
      `🧠 **Why:** ${verdict.reason}`,
      quote(message.content),
    ];
    if (verdict.category === 'self_harm') details.push('💙 **Possible self-harm.** Please check in with them kindly and privately. Do not punish.');
    details.push('🎛️ React to act: 🗑️ delete · ⏱️ timeout 1h · 👢 kick · 🔨 ban');
    const logMsg = await ctx.log(guild, config.channels.automodLog, ctx.card({
      kind: 'automod', title: '🧠 AI flag: needs a moderator', author: author.user,
      summary: `The AI flagged a message from <@${author.id}> in <#${message.channelId}>. Nothing was deleted. ${ctx.jumpLink(guild.id, message.channelId, message.id)}`,
      details, footer: `User ID ${author.id}`,
    }));
    await ctx.attachActions?.(logMsg, { guildId: guild.id, targetId: author.id, channelId: message.channelId, messageId: message.id });
  }

  // ---------- hooks used by index.js ----------

  ctx.onUserMessage = async (message, guild, author) => {
    if (await runAutomod(message, guild, author)) return true; // handled; stop here
    if (ai && !ctx.isExempt(author) && !ctx.isCommand(message.content)) {
      aiReview(message, guild, author).catch((e) => console.warn('[ai]', e.message));
    }
    return false;
  };

  client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
    if (newMessage.partial || newMessage.author?.bot || !newMessage.guildId) return;
    if (oldMessage && oldMessage.content === newMessage.content) return; // embed loaded, not a real edit
    try {
      const guild = newMessage.guild ?? (await newMessage.resolveGuild());
      const author = newMessage.member ?? (await guild.members.resolve(newMessage.author.id));
      await runAutomod(newMessage, guild, author, { edited: true });
    } catch (err) {
      console.warn('[automod edit]', err.message);
    }
  });

  client.on(Events.Ready, () => {
    // Restore timed mutes and temporary bans after a restart (ones that ended while offline run straight away).
    for (const [key, until] of Object.entries(mutes.data)) {
      const [guildId, userId] = key.split(':');
      const guild = client.guilds.get(guildId);
      if (guild && until) scheduleUnmute(guild, userId, until);
    }
    for (const [key, until] of Object.entries(tempbans.data)) {
      const [guildId, userId] = key.split(':');
      const guild = client.guilds.get(guildId);
      if (guild) scheduleUnban(guild, userId, until);
    }
  });

  setInterval(() => { for (const t of trackers.values()) t.sweep(); }, 60e3).unref();
}
