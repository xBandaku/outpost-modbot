// Private help for members: modmail (DM the bot) and tickets (react on a panel). Both use threads.
import { join } from 'node:path';
import { Events, ChannelType } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';
import { fetchHistory, formatTranscript } from '../transcript.js';

const THREAD_NAME_MAX = 90;
const CLOSE = '🔒';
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
    const intro = await client.channels.send(thread.id, {
      content: staffPing(guild),
      embeds: [ctx.card({
        kind: 'info', title: '📬 New modmail', author: user,
        summary: `<@${user.id}> messaged the staff team.${member ? '' : ' ⚠️ They are **not** in the server.'}`,
        details: ['💬 Type here to reply: your message is sent to them as **Test Server staff**.', '🤫 Lines starting with `//` stay private to staff.', `✅ \`${config.prefix}close [reason]\` or react ${CLOSE} when you're done. A transcript goes to #${config.modmail.channel}.`],
        footer: `User ID ${user.id}`,
      })],
    });
    await intro?.react?.(CLOSE).catch(() => {});
    open.data.threads[key('modmail', user.id)] = { userId: user.id, threadId: thread.id, guildId: guild.id, kind: 'modmail', openedAt: Date.now() };
    open.save();
    ctx.stat?.('modmailOpen');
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

  // Each category is one reaction on the panel, with its own thread name, intro and staff ping.
  // 📩 is the old single-button panel; it still works and opens a "General" ticket.
  const LEGACY = { emoji: '📩', name: 'General', intro: "Tell us what's going on, and a staff member will be with you soon." };
  const categories = () => (config.tickets?.categories?.length ? config.tickets.categories : [LEGACY]);
  const strip = (e) => (e ?? '').replace(/️/g, '');
  const categoryFor = (emoji) => [...categories(), LEGACY].find((c) => strip(c.emoji) === strip(emoji));
  const pingFor = (guild, cat) => {
    if (cat.pingRole === null) return undefined; // explicitly no ping
    const role = ctx.findRole(guild, cat.pingRole ?? config.modmail?.pingRole ?? 'Moderator');
    return role ? `<@&${role.id}>` : undefined;
  };

  ctx.command({
    name: 'ticketpanel', category: 'Setup', perm: P.ManageGuild, usage: 'ticketpanel', description: 'post the "open a ticket" panel here',
    run: async ({ message }) => {
      const cats = categories();
      const panel = await client.channels.send(message.channelId, { embeds: [ctx.card({
        kind: 'info', title: '🎫 Need help from staff?',
        summary: `React below to open a **private ticket**. Only you and the staff team can see it.`,
        details: [
          ...cats.map((c) => `${c.emoji} **${c.name}**${c.description ? `: ${c.description}` : ''}`),
          '',
          `You can also just **DM ${client.user.username}** to reach staff.`,
        ],
      })] });
      for (const c of cats) await panel.react(c.emoji).catch((e) => console.warn(`[tickets] react ${c.emoji}: ${e.message}`));
      open.data.panels.push(panel.id);
      open.save();
      ctx.markBotDeleted(message.id);
      await message.delete().catch(() => {});
    },
  });

  client.on(Events.MessageReactionAdd, async (p) => {
    if (!config.tickets?.enabled || p.userId === client.user.id) return;
    if (!open.data.panels.includes(p.messageId)) return;
    const cat = categoryFor(p.emoji?.name);
    if (!cat) return;
    const guild = client.guilds.get(p.reaction?.guildId);
    if (!guild) return;
    const user = p.user ?? (await client.users.resolve(p.userId).catch(() => null));
    // Remove their reaction so the panel stays clean and can be used again.
    const panel = await client.channels.fetchMessage(p.channelId, p.messageId).catch(() => null);
    await panel?.removeReaction?.(p.emoji.name, p.userId).catch(() => {});
    if (!user || user.bot) return;

    const existing = open.data.threads[key('ticket', user.id)];
    if (existing) {
      await user.send(`You already have an open ticket: ${ctx.appUrl}/channels/${guild.id}/${existing.threadId}`).catch(() => {});
      return;
    }
    try {
      // Each step names itself in the error, so a permission problem says exactly what to fix.
      const step = (label, promise) => promise.catch((err) => { throw new Error(`${label}: ${err.message}`); });
      const channel = await step('find the panel channel', client.channels.resolve(p.channelId));
      const thread = await step('create the private thread', channel.threads.create({ name: `${cat.emoji} ${cat.name.toLowerCase()}-${safeName(user.username)}`.slice(0, THREAD_NAME_MAX), type: ChannelType.PrivateThread, invitable: true, autoArchiveDuration: 10080 }));
      try {
        await thread.members.add(user.id);
      } catch (err) {
        // invitable must stay true: with it off, Outpost only lets thread moderators add people, and a bot
        // can't be given that. If adding still fails, don't leave an empty thread open; send them to modmail.
        await thread.delete?.().catch(() => thread.setArchived?.(true).catch(() => {}));
        console.warn(`[tickets] couldn't add ${user.username} to a ticket thread (${err.message}); sent them to modmail`);
        ctx.stat?.('ticketNoThread');
        await user.send(
          `Sorry, I couldn't open a private ticket for you right now.\n\n` +
          `No problem: **just reply here** with what you need, and it goes straight to the **${guild.name}** staff team.`,
        ).catch(() => {});
        return;
      }
      const intro = await client.channels.send(thread.id, {
        content: `<@${user.id}> ${pingFor(guild, cat) ?? ''}`.trim(),
        embeds: [ctx.card({
          kind: 'info', title: `${cat.emoji} ${cat.name} ticket`, author: user,
          summary: `Hi <@${user.id}>! ${cat.intro ?? LEGACY.intro}`,
          details: ['🔒 Only you and staff can see this thread.', `✅ Staff can close it with \`${config.prefix}close\` or by reacting ${CLOSE}.`],
          footer: `User ID ${user.id}`,
        })],
      });
      await intro?.react?.(CLOSE).catch(() => {});
      open.data.threads[key('ticket', user.id)] = { userId: user.id, threadId: thread.id, guildId: guild.id, kind: 'ticket', category: cat.name, openedAt: Date.now() };
      open.save();
      ctx.stat?.('ticketOpen');
      ctx.stat?.(`ticket:${cat.name}`);
      await ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'info', title: `${cat.emoji} Ticket opened: ${cat.name}`, author: user, summary: `<@${user.id}> opened a **${cat.name}** ticket: <#${thread.id}>.`,
      }));
    } catch (err) {
      console.warn(`[tickets] ${err.message}`);
      await user.send("Sorry, I couldn't open a ticket right now. Please DM me instead and I'll pass it to staff.").catch(() => {});
    }
  });

  // ---------- closing (both kinds): !close or a 🔒 reaction, with a transcript to #modmail ----------

  async function sendTranscript(guild, thread, entry, moderator, reason) {
    const dest = ctx.findChannel(guild, config.modmail?.channel ?? 'modmail');
    if (!dest || !thread?.messages?.fetch) return false;
    const user = await client.users.resolve(entry.userId).catch(() => null);
    const label = entry.kind === 'modmail' ? 'Modmail' : `${entry.category ?? 'General'} ticket`;
    const messages = await fetchHistory(thread);
    const text = formatTranscript(messages, {
      title: `${label} transcript: ${thread.name ?? thread.id}`,
      opener: user ? `${user.username} (${entry.userId})` : entry.userId,
      closer: `${moderator.user?.username ?? moderator.id} (${moderator.id})`, reason,
    });
    await client.channels.send(dest.id, {
      embeds: [ctx.card({
        kind: 'info', title: `📜 ${label} transcript`, author: user ?? undefined,
        summary: `${label} with <@${entry.userId}> closed by <@${moderator.id}>.`,
        details: [`📝 **Reason:** ${reason}`, `💬 **Messages:** ${messages.length}`, `🧵 Thread: <#${thread.id}>`],
        footer: `User ID ${entry.userId}`,
      }).setTimestamp(new Date())],
      files: [{ name: `transcript-${entry.kind}-${entry.userId}-${Date.now()}.txt`, data: Buffer.from(text, 'utf8') }],
    });
    return true;
  }

  async function closeThread(guild, threadId, moderator, reason) {
    const found = byThread(threadId);
    if (!found) return false;
    const [entryKey, entry] = found;
    ctx.stat?.(entry.kind === 'modmail' ? 'modmailClose' : 'ticketClose');
    delete open.data.threads[entryKey];
    open.save();
    const thread = await client.channels.resolve(threadId).catch(() => null);
    const sent = await sendTranscript(guild, thread, entry, moderator, reason).catch((err) => {
      console.warn(`[transcript] ${err.message}`);
      return false;
    });
    const user = await client.users.resolve(entry.userId).catch(() => null);
    if (entry.kind === 'modmail') {
      await user?.send(`✅ Your conversation with the **Test Server** staff team was closed. (${reason})
Send another message any time to start a new one.`).catch(() => {});
    }
    await client.channels.send(threadId, `✅ Closed by <@${moderator.id}>: ${reason}${sent ? '' : ' (⚠️ transcript could not be saved)'}`).catch(() => {});
    await thread?.setLocked?.(true).catch(() => {});
    await thread?.setArchived?.(true).catch(() => {});
    await ctx.log(guild, config.channels.modLog, ctx.card({
      kind: 'create', title: `${entry.kind === 'modmail' ? '📬 Modmail' : '🎫 Ticket'} closed`, author: moderator.user,
      summary: `<@${moderator.id}> closed the ${entry.kind} with <@${entry.userId}>.`,
      details: [`📝 **Reason:** ${reason}`, `🧵 Thread: <#${threadId}>`, sent ? `📜 Transcript in #${config.modmail?.channel ?? 'modmail'}` : '⚠️ No transcript saved'],
    }));
    return true;
  }
  ctx.closeSupportThread = closeThread;

  ctx.command({
    name: 'close', category: 'Moderation', perm: P.ModerateMembers, usage: 'close [reason]', description: 'close this modmail or ticket thread (saves a transcript)',
    run: async ({ message, guild, moderator, args }) => {
      if (!byThread(message.channelId)) return message.reply('This command only works inside a modmail or ticket thread.');
      await closeThread(guild, message.channelId, moderator, args.join(' ') || 'Resolved');
    },
  });

  client.on(Events.MessageReactionAdd, async (p) => {
    if (p.emoji?.name !== CLOSE || p.userId === client.user.id || !byThread(p.channelId)) return;
    const guild = client.guilds.get(p.reaction?.guildId) ?? home();
    if (!guild) return;
    const moderator = await guild.members.resolve(p.userId).catch(() => null);
    if (!moderator?.permissions.has(P.ModerateMembers)) {
      const msg = await client.channels.fetchMessage(p.channelId, p.messageId).catch(() => null);
      await msg?.removeReaction?.(CLOSE, p.userId).catch(() => {});
      return;
    }
    await closeThread(guild, p.channelId, moderator, 'Closed with 🔒').catch((err) => console.warn(`[close] ${err.message}`));
  });
}
