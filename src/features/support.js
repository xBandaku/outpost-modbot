// Private help for members: modmail (DM the bot) and tickets (react on a panel). Both use threads.
import { join } from 'node:path';
import { Events, ChannelType } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';

const THREAD_NAME_MAX = 90;
const safeName = (s) => s.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, THREAD_NAME_MAX) || 'member';

export function setupSupport(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  // "kind:userId" -> { userId, threadId, guildId, kind: 'modmail'|'ticket', openedAt }
  // Keyed by kind too, so a member can have a modmail and a ticket open at once without one replacing the other.
  const open = new JsonFile(join(ctx.dataDir, 'support.json'), { threads: {}, panels: [] });
  const key = (kind, userId) => `${kind}:${userId}`;
  const byThread = (threadId) => Object.entries(open.data.threads).find(([, t]) => t.threadId === threadId);
  const opening = new Map(); // userId -> Promise<threadId>, so two quick DMs don't open two threads
  const staffPing = (guild) => {
    const role = ctx.findRole(guild, config.modmail?.pingRole ?? 'Moderator');
    return role ? `<@&${role.id}>` : undefined;
  };
  const home = () => ctx.guildList()[0]; // Outpost_Guard serves one server

  // ---------- modmail: DMs to the bot ----------

  async function openModmail(user) {
    const guild = home();
    const channel = guild && ctx.findChannel(guild, config.modmail.channel);
    if (!channel) throw new Error(`#${config.modmail.channel} not found`);
    const thread = await channel.threads.create({ name: `📬 ${safeName(user.username)}`, type: ChannelType.PublicThread, autoArchiveDuration: 10080 });
    const member = await guild.members.resolve(user.id).catch(() => null);
    await client.channels.send(thread.id, {
      content: staffPing(guild),
      embeds: [ctx.card({
        kind: 'info', title: '📬 New modmail', author: user,
        summary: `<@${user.id}> messaged the staff team.${member ? '' : ' ⚠️ They are **not** in the server.'}`,
        details: ['💬 Type here to reply: your message is sent to them as **Test Server staff**.', '🔒 Lines starting with `//` stay private to staff.', `✅ \`${config.prefix}close [reason]\` when you're done.`],
        footer: `User ID ${user.id}`,
      })],
    });
    open.data.threads[key('modmail', user.id)] = { userId: user.id, threadId: thread.id, guildId: guild.id, kind: 'modmail', openedAt: Date.now() };
    open.save();
    return thread.id;
  }

  ctx.onDirectMessage = async (message) => {
    if (!config.modmail?.enabled || message.author.bot) return;
    try {
      const uid = message.author.id;
      const entry = open.data.threads[key('modmail', uid)];
      const isNew = !entry && !opening.has(uid);
      if (isNew) opening.set(uid, openModmail(message.author).finally(() => opening.delete(uid)));
      const threadId = entry?.threadId ?? (await opening.get(uid));
      const files = [...(message.attachments?.values?.() ?? [])].map((a) => a.url).join('\n');
      await client.channels.send(threadId, { embeds: [ctx.card({
        kind: 'message', title: '💬 Member', author: message.author,
        summary: `${message.content || ''}${files ? `\n${files}` : ''}`.slice(0, 3900) || '*(empty)*',
      })] });
      await message.react('✅').catch(() => {});
      if (isNew) {
        await message.reply('📬 Your message has been sent to the **Test Server** staff team. Anything else you send here goes to them too. A staff member will reply here soon.');
      }
    } catch (err) {
      console.warn(`[modmail] ${err.message}`);
      await message.reply("Sorry, I couldn't reach the staff team right now. Please try again later.").catch(() => {});
    }
  };

  // Staff replies inside a modmail thread are relayed to the member.
  client.on(Events.MessageCreate, async (message) => {
    if (!message.guildId || message.author.bot || message.content.startsWith(config.prefix)) return;
    const found = byThread(message.channelId);
    if (!found || found[1].kind !== 'modmail') return;
    if (message.content.startsWith('//')) return; // internal staff note
    const { userId } = found[1];
    try {
      const user = await client.users.resolve(userId);
      await user.send(`**Test Server staff:** ${message.content}`.slice(0, 3900));
      await message.react('📨').catch(() => {});
    } catch (err) {
      await message.reply(`⚠️ Couldn't deliver that: ${err.message}. They may have DMs turned off or left the server.`).catch(() => {});
    }
  });

  // ---------- tickets: react on a panel to get a private thread ----------

  const TICKET = '📩';

  ctx.command({
    name: 'ticketpanel', category: 'Setup', perm: P.ManageGuild, usage: 'ticketpanel', description: 'post the "open a ticket" panel here',
    run: async ({ message }) => {
      const panel = await client.channels.send(message.channelId, { embeds: [ctx.card({
        kind: 'info', title: '🎫 Need help from staff?',
        summary: `React with ${TICKET} below to open a **private ticket**. Only you and the staff team can see it.`,
        details: ['Use it for reports, appeals, questions or anything you would rather not say in public.', `You can also just **DM ${client.user.username}** to reach staff.`],
      })] });
      await panel.react(TICKET);
      open.data.panels.push(panel.id);
      open.save();
      ctx.markBotDeleted(message.id);
      await message.delete().catch(() => {});
    },
  });

  client.on(Events.MessageReactionAdd, async (p) => {
    if (!config.tickets?.enabled || p.emoji.name !== TICKET || p.userId === client.user.id) return;
    if (!open.data.panels.includes(p.messageId)) return;
    const guild = client.guilds.get(p.reaction?.guildId);
    if (!guild) return;
    const user = p.user ?? (await client.users.resolve(p.userId).catch(() => null));
    // Remove their reaction so the panel stays clean and can be used again.
    const panel = await client.channels.fetchMessage(p.channelId, p.messageId).catch(() => null);
    await panel?.removeReaction?.(TICKET, p.userId).catch(() => {});
    if (!user || user.bot) return;

    const existing = open.data.threads[key('ticket', user.id)];
    if (existing) {
      await user.send(`You already have an open ticket: ${ctx.appUrl}/channels/${guild.id}/${existing.threadId}`).catch(() => {});
      return;
    }
    try {
      const channel = await client.channels.resolve(p.channelId);
      const thread = await channel.threads.create({ name: `🎫 ${safeName(user.username)}`, type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 10080 });
      await thread.members.add(user.id);
      await client.channels.send(thread.id, {
        content: `<@${user.id}> ${staffPing(guild) ?? ''}`.trim(),
        embeds: [ctx.card({
          kind: 'info', title: '🎫 Ticket opened', author: user,
          summary: `Hi <@${user.id}>! Tell us what's going on, and a staff member will be with you soon.`,
          details: ['🔒 Only you and staff can see this thread.', `✅ Staff can close it with \`${config.prefix}close\`.`],
          footer: `User ID ${user.id}`,
        })],
      });
      open.data.threads[key('ticket', user.id)] = { userId: user.id, threadId: thread.id, guildId: guild.id, kind: 'ticket', openedAt: Date.now() };
      open.save();
      await ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'info', title: '🎫 Ticket opened', author: user, summary: `<@${user.id}> opened a ticket: <#${thread.id}>.`,
      }));
    } catch (err) {
      console.warn(`[tickets] ${err.message}`);
      await user.send("Sorry, I couldn't open a ticket right now. Please DM me instead and I'll pass it to staff.").catch(() => {});
    }
  });

  // ---------- closing (both kinds) ----------

  ctx.command({
    name: 'close', category: 'Moderation', perm: P.ModerateMembers, usage: 'close [reason]', description: 'close this modmail or ticket thread',
    run: async ({ message, guild, moderator, args }) => {
      const found = byThread(message.channelId);
      if (!found) return message.reply('This command only works inside a modmail or ticket thread.');
      const [entryKey, entry] = found;
      const { userId } = entry;
      const reason = args.join(' ') || 'Resolved';
      delete open.data.threads[entryKey];
      open.save();
      const user = await client.users.resolve(userId).catch(() => null);
      if (entry.kind === 'modmail') {
        await user?.send(`✅ Your conversation with the **Test Server** staff team was closed. (${reason})\nSend another message any time to start a new one.`).catch(() => {});
      }
      await message.reply(`✅ Closed by <@${moderator.id}>: ${reason}`);
      const thread = await client.channels.resolve(message.channelId).catch(() => null);
      await thread?.setLocked?.(true).catch(() => {});
      await thread?.setArchived?.(true).catch(() => {});
      await ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'create', title: `${entry.kind === 'modmail' ? '📬 Modmail' : '🎫 Ticket'} closed`, author: moderator.user,
        summary: `<@${moderator.id}> closed the ${entry.kind} with <@${userId}>.`,
        details: [`📝 **Reason:** ${reason}`, `🧵 Thread: <#${message.channelId}>`],
      }));
    },
  });
}

