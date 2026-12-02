// Ban appeals: a banned member DMs the bot, and a thread opens in #modmail for staff to decide.
// Staff reply in the thread (relayed like modmail), then `!accept` (unban) or `!deny` (cooldown before the next appeal).
import { join } from 'node:path';
import { Events, ChannelType } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';
import { fetchHistory, formatTranscript } from '../transcript.js';

const DAY = 864e5;
const safeName = (s) => s.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 80) || 'member';

export function setupAppeals(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const cfg = ctx.live(() => ({ enabled: true, channel: config.modmail?.channel ?? 'modmail', cooldownDays: 30, ...(config.appeals ?? {}) }));
  const store = new JsonFile(join(ctx.dataDir, 'appeals.json'), { open: {}, denied: {} });
  const opening = new Map();
  const byThread = (threadId) => Object.entries(store.data.open).find(([, a]) => a.threadId === threadId);

  // ---------- reminders: ping staff when an appeal has waited too long for an answer ----------
  const waitingSince = (a) => Math.max(a.openedAt ?? 0, a.lastStaffAt ?? 0);
  /** Open appeals in a server with how long each has waited for staff (for the weekly report). */
  const openFor = (guildId, now = Date.now()) => Object.entries(store.data.open)
    .filter(([, a]) => a.guildId === guildId)
    .map(([userId, a]) => ({ userId, threadId: a.threadId, waitingHours: (now - waitingSince(a)) / 36e5 }));
  async function remindTick(now = Date.now()) {
    let sent = 0;
    for (const [userId, a] of Object.entries(store.data.open)) {
      const guild = client.guilds?.get?.(a.guildId);
      if (!guild) continue;
      await ctx.withGuild(guild, async () => {
        const hours = Number(config.appeals?.remindAfterHours ?? 48);
        if (!hours || now - waitingSince(a) < hours * 36e5) return;
        if (a.remindedAt && a.remindedAt >= waitingSince(a)) return; // once per wait, not every half hour
        const role = ctx.findRole(guild, config.modmail?.pingRole ?? 'Moderator');
        const waited = Math.floor((now - waitingSince(a)) / 36e5);
        const ok = await client.channels.send(a.threadId, `${role ? `<@&${role.id}> ` : ''}⏰ This ban appeal from <@${userId}> has waited **${waited} hours** for a staff reply. Answer here, or use \`${config.prefix}accept\` / \`${config.prefix}deny\`.`).then(() => true).catch(() => false);
        if (ok) { a.remindedAt = now; store.save(); sent++; }
      }).catch(() => {});
    }
    return sent;
  }
  ctx.appeals = { openFor, remindTick };
  setInterval(() => remindTick().catch(() => {}), 30 * 60e3).unref?.();

  /** The ban record, or null if they aren't banned. */
  async function banOf(guild, userId) {
    try {
      return await guild.fetchBan(userId);
    } catch {
      return null;
    }
  }

  /** Called by the ban command before banning, while the bot can still DM them. */
  ctx.notifyBan = async (user, guild, reason, length = null) => {
    if (!cfg.enabled) return;
    const how = length ? `for **${length}** (you'll be unbanned automatically)` : 'permanently';
    await user.send(
      `🔨 You have been banned from **${guild.name}** ${how}.\n📝 Reason: ${reason}\n\n` +
      `If you think this was a mistake, reply here with **why you should be unbanned**. Your appeal goes to the staff team.`,
    ).catch(() => {});
  };

  async function openAppeal(user, guild, ban, text) {
    const channel = ctx.findChannel(guild, cfg.channel);
    if (!channel) throw new Error(`${ctx.channelLabel(guild, cfg.channel)} not found`);
    const thread = await channel.threads.create({ name: `⚖️ ${safeName(user.username)}`, type: ChannelType.PublicThread, autoArchiveDuration: 10080 });
    const lastBan = (ctx.cases?.forUser(guild.id, user.id) ?? []).filter((c) => c.type === 'ban').at(-1);
    const role = ctx.findRole(guild, config.modmail?.pingRole ?? 'Moderator');
    await client.channels.send(thread.id, {
      content: role ? `<@&${role.id}>` : undefined,
      embeds: [ctx.card({
        kind: 'danger', title: '⚖️ Ban appeal', author: user,
        summary: `<@${user.id}> is asking to be unbanned.`,
        details: [
          `📝 **Ban reason:** ${ban?.reason || lastBan?.reason || 'unknown'}`,
          lastBan && `📁 **Case:** #${lastBan.id} on ${lastBan.at.slice(0, 10)}`,
          `💬 **Appeal:**\n${text.slice(0, 1500) || '*(empty)*'}`,
          '',
          `💬 Type here to reply to them. Lines starting with \`//\` stay private.`,
          `✅ \`${config.prefix}accept [note]\` unbans them · ❌ \`${config.prefix}deny [reason]\` refuses (they can appeal again in ${cfg.cooldownDays} days)`,
        ].filter((l) => l !== null && l !== undefined && l !== false),
        footer: `User ID ${user.id}`,
      })],
    });
    store.data.open[user.id] = { threadId: thread.id, guildId: guild.id, openedAt: Date.now() };
    ctx.stat?.('appealOpen');
    store.save();
    return thread.id;
  }

  // DMs from banned people become appeals; everything else falls through to modmail.
  const modmail = ctx.onDirectMessage;
  /** The server that banned this person (and the ban), checking every server with appeals on. */
  async function bannedIn(uid) {
    for (const g of ctx.guildList()) {
      if ((ctx.settings?.for(g.id) ?? config).appeals?.enabled === false) continue;
      const ban = await banOf(g, uid);
      if (ban) return { guild: g, ban };
    }
    return null;
  }

  ctx.onDirectMessage = async (message) => {
    const uid = message.author.id;
    if (message.author.bot) return modmail?.(message);
    let entry = store.data.open[uid];
    try {
      // An appeal left open after the ban was lifted another way (tempban ended, !unban): close the record so
      // their DMs reach modmail instead of an old appeal thread.
      if (entry) {
        const g = client.guilds.get(entry.guildId);
        // Only a real "no such ban" (404) counts; a passing API error must not close a live appeal.
        const lifted = g?.fetchBan ? await g.fetchBan(uid).then(() => false, (err) => ctx.isGone(err)) : false;
        if (lifted) { delete store.data.open[uid]; store.save(); entry = null; }
      }
      if (entry || opening.has(uid)) {
        const threadId = entry?.threadId ?? (await opening.get(uid));
        try {
          await client.channels.send(threadId, { embeds: [ctx.card({ kind: 'message', title: '💬 Appellant', author: message.author, summary: message.content.slice(0, 3900) || '*(empty)*' })] });
          await message.react('✅').catch(() => {});
          return;
        } catch (err) {
          // The appeal thread was deleted: forget it and start over below.
          if (!entry || !ctx.isGone(err)) throw err;
          delete store.data.open[uid];
          store.save();
        }
      }
      const found = await bannedIn(uid);
      if (!found) return modmail?.(message);
      await ctx.withGuild(found.guild, () => startAppeal(message, found.guild, found.ban));
    } catch (err) {
      console.warn(`[appeals] ${err.message}`);
      await message.reply("Sorry, I couldn't send your appeal right now. Please try again later.").catch(() => {});
    }
  };

  async function startAppeal(message, guild, ban) {
    const uid = message.author.id;
    {
      const deniedAt = store.data.denied[`${guild.id}:${uid}`] ?? store.data.denied[uid];
      if (deniedAt && Date.now() - deniedAt < cfg.cooldownDays * DAY) {
        const days = Math.ceil((deniedAt + cfg.cooldownDays * DAY - Date.now()) / DAY);
        return message.reply(`Your last appeal was refused. You can appeal again in ${days} day(s).`);
      }
      opening.set(uid, openAppeal(message.author, guild, ban, message.content ?? '').finally(() => opening.delete(uid)));
      await opening.get(uid);
      await message.reply(`⚖️ Your appeal has been sent to the **${guild.name}** staff team. They may ask you questions here. You'll get a reply when they decide.`);
    }
  }

  // Staff messages in an appeal thread go to the appellant.
  client.on(Events.MessageCreate, async (message) => {
    if (!message.guildId || message.author.bot || ctx.isCommand(message.content) || message.content.startsWith('//')) return;
    const found = byThread(message.channelId);
    if (!found) return;
    try {
      const user = await client.users.resolve(found[0]);
      await user.send(`**Staff:** ${message.content}`.slice(0, 3900));
      found[1].lastStaffAt = Date.now(); // staff answered: the reminder clock starts again
      store.save();
      await message.react('📨').catch(() => {});
    } catch (err) {
      await message.reply(`⚠️ Couldn't deliver that: ${err.message}`).catch(() => {});
    }
  });

  async function decide({ message, guild, moderator, args }, accepted) {
    const found = byThread(message.channelId);
    if (!found) return message.reply('This command only works inside a ban appeal thread.');
    const [userId] = found;
    const note = args.join(' ') || (accepted ? 'Appeal accepted' : 'Appeal denied');
    if (accepted) {
      try {
        await guild.unban(userId, `Appeal accepted by ${moderator.user?.username}: ${note}`);
      } catch (err) {
        return message.reply(`⚠️ Couldn't unban them: ${err.message}`);
      }
      ctx.cases?.add(guild.id, { userId, type: 'unban', moderatorId: moderator.id, reason: `Appeal accepted: ${note}` });
      ctx.clearTempBan?.(guild.id, userId);
      delete store.data.denied[`${guild.id}:${userId}`];
      delete store.data.denied[userId];
    } else {
      store.data.denied[`${guild.id}:${userId}`] = Date.now(); // per server: a refusal in one server doesn't block another
    }
    delete store.data.open[userId];
    store.save();
    ctx.stat?.(accepted ? 'appealAccept' : 'appealDeny');

    const user = await client.users.resolve(userId).catch(() => null);
    const invite = cfg.inviteUrl ? `\nRejoin here: ${cfg.inviteUrl}` : '';
    await user?.send(accepted
      ? `✅ Your appeal to **${guild.name}** was **accepted** and you have been unbanned. (${note})${invite}`
      : `❌ Your appeal to **${guild.name}** was **refused**. (${note})\nYou can appeal again in ${cfg.cooldownDays} days.`).catch(() => {});

    const thread = await client.channels.resolve(message.channelId).catch(() => null);
    await client.channels.send(message.channelId, `${accepted ? '✅ Accepted' : '❌ Denied'} by <@${moderator.id}>: ${note}`).catch(() => {});
    let transcriptSent = false;
    try {
      const dest = ctx.findChannel(guild, cfg.channel);
      if (dest && thread?.messages?.fetch) {
        const text = formatTranscript(await fetchHistory(thread), {
          title: `Ban appeal transcript: ${thread.name ?? thread.id}`, opener: `${user?.username ?? '?'} (${userId})`,
          closer: `${moderator.user?.username ?? moderator.id} (${moderator.id})`, reason: `${accepted ? 'ACCEPTED' : 'DENIED'}: ${note}`,
        });
        await client.channels.send(dest.id, { content: `📜 Appeal transcript for <@${userId}>`, files: [{ name: `transcript-appeal-${userId}-${Date.now()}.txt`, data: Buffer.from(text, 'utf8') }] });
        transcriptSent = true;
      }
    } catch (err) {
      console.warn(`[appeals] transcript: ${err.message}`);
    }
    await ctx.closeThreadChannel(thread);
    await ctx.log(guild, config.channels.modLog, ctx.card({
      kind: accepted ? 'create' : 'danger', title: `⚖️ Appeal ${accepted ? 'accepted' : 'denied'}`, author: moderator.user,
      summary: `<@${moderator.id}> ${accepted ? 'accepted' : 'denied'} the ban appeal from <@${userId}>${accepted ? ' and unbanned them' : ''}.`,
      details: [`📝 **Note:** ${note}`, `🧵 Thread: <#${message.channelId}>`, transcriptSent ? '📜 Transcript saved' : '⚠️ No transcript saved'],
      footer: `User ID ${userId}`,
    }));
  }

  ctx.command({
    name: 'accept', category: 'Moderation', perm: P.BanMembers, usage: 'accept [note]', description: 'accept this ban appeal and unban them',
    run: (args) => decide(args, true),
  });
  ctx.command({
    name: 'deny', category: 'Moderation', perm: P.BanMembers, usage: 'deny [reason]', description: 'refuse this ban appeal',
    run: (args) => decide(args, false),
  });
}
