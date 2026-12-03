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
  const open = new JsonFile(join(ctx.dataDir, 'support.json'), { threads: {}, panels: [], ticketPanels: {} });
  open.data.ticketPanels ??= {};
  const key = (kind, userId) => `${kind}:${userId}`;
  const byThread = (threadId) => Object.entries(open.data.threads).find(([, t]) => t.threadId === threadId);
  ctx.supportThreads = () => open.data.threads; // for !debug modmail
  const opening = new Map(); // userId -> Promise<threadId>, so two quick DMs don't open two threads
  const ticketOpening = new Set(); // userIds whose ticket is being created right now
  const staffPing = (guild) => {
    const role = ctx.findRole(guild, config.modmail?.pingRole ?? 'Moderator');
    return role ? `<@&${role.id}>` : undefined;
  };
  const home = () => ctx.guildList()[0]; // fallback when an event carries no server

  // ---------- modmail: DMs to the bot ----------

  // Which server is a DM for? The one with an open conversation, else the only shared server with modmail
  // on, else we ask. userId -> { guildIds, held: [messages] } while we wait for them to pick.
  const picking = new Map();
  const modmailOn = (guild) => (ctx.settings?.for(guild.id) ?? config).modmail?.enabled;
  async function sharedGuilds(userId) {
    const out = [];
    for (const g of ctx.guildList()) {
      if (!modmailOn(g)) continue;
      if (await g.members.resolve(userId).catch(() => null)) out.push(g);
    }
    return out;
  }

  async function openModmail(user, guild) {
    const channel = guild && ctx.findChannel(guild, config.modmail.channel);
    if (!channel) throw new Error(`${ctx.channelLabel(guild, config.modmail.channel)} not found`);
    const thread = await channel.threads.create({ name: `📬 ${safeName(user.username)}`, type: ChannelType.PublicThread, autoArchiveDuration: 10080 });
    const member = await guild.members.resolve(user.id).catch(() => null);
    const intro = await client.channels.send(thread.id, {
      content: staffPing(guild),
      embeds: [ctx.card({
        kind: 'info', title: '📬 New modmail', author: user,
        summary: `<@${user.id}> messaged the staff team.${member ? '' : ' ⚠️ They are **not** in the server.'}`,
        details: [`💬 Type here to reply: your message is sent to them as **${guild.name} staff**.`, '🤫 Lines starting with `//` stay private to staff.', `✅ \`${config.prefix}close [reason]\` or react ${CLOSE} when you're done. A transcript goes to <#${channel.id}>.`],
        footer: `User ID ${user.id}`,
      })],
    });
    await intro?.react?.(CLOSE).catch(() => {});
    open.data.threads[key('modmail', user.id)] = { userId: user.id, threadId: thread.id, guildId: guild.id, kind: 'modmail', openedAt: Date.now() };
    open.save();
    ctx.stat?.('modmailOpen');
    return thread.id;
  }

  /** Sends one DM into the server's modmail thread, opening the thread first if needed. */
  async function relayToModmail(message, guild) {
    const uid = message.author.id;
    const entry = open.data.threads[key('modmail', uid)];
    const isNew = !entry && !opening.has(uid);
    if (isNew) opening.set(uid, openModmail(message.author, guild).finally(() => opening.delete(uid)));
    let threadId = entry?.threadId ?? (await opening.get(uid));
    const files = [...(message.attachments?.values?.() ?? [])].map((a) => a.url).join('\n');
    const body = { embeds: [ctx.card({
      kind: 'message', title: '💬 Member', author: message.author,
      summary: `${message.content || ''}${files ? `\n${files}` : ''}`.slice(0, 3900) || '*(empty)*',
    })] };
    try {
      await client.channels.send(threadId, body);
    } catch (err) {
      // Staff deleted the thread by hand: forget it and open a fresh one, or the member could never reach staff again.
      if (!entry || !ctx.isGone(err)) throw err;
      delete open.data.threads[key('modmail', uid)];
      open.save();
      threadId = await openModmail(message.author, guild);
      await client.channels.send(threadId, body);
    }
    await message.react('✅').catch(() => {});
    if (isNew) {
      await message.reply(`📬 Your message has been sent to the **${guild.name}** staff team. Anything else you send here goes to them too. A staff member will reply here soon.`);
    }
  }

  ctx.onDirectMessage = async (message) => {
    if (message.author.bot) return;
    const uid = message.author.id;
    try {
      // 1. An open conversation, or one being opened right now, decides the server.
      const entry = open.data.threads[key('modmail', uid)];
      let guild = entry ? client.guilds.get(entry.guildId) : null;

      // 2. They were asked to pick a server and replied with a number.
      const pick = picking.get(uid);
      if (!guild && pick) {
        const n = Number.parseInt(message.content, 10);
        const chosen = Number.isInteger(n) ? client.guilds.get(pick.guildIds[n - 1]) : null;
        if (!chosen) {
          pick.held.push(message);
          return message.reply(`Reply with a number from 1 to ${pick.guildIds.length} to choose the server.`);
        }
        picking.delete(uid);
        return ctx.withGuild(chosen, async () => { for (const m of pick.held) await relayToModmail(m, chosen); });
      }

      // 3. Otherwise: the one server they share with the bot, or ask.
      if (!guild) {
        const shared = await sharedGuilds(uid);
        if (shared.length > 1) {
          picking.set(uid, { guildIds: shared.map((g) => g.id), held: [message] });
          return message.reply(`Which server's staff do you want to reach?\n${shared.map((g, i) => `**${i + 1}.** ${g.name}`).join('\n')}\n\nReply with the number.`);
        }
        guild = shared[0] ?? (ctx.guildList().length === 1 ? home() : null);
      }
      // Never go quiet: before, these cases just returned and the person got no answer at all.
      if (!guild) {
        console.warn(`[modmail] DM from ${uid}: no shared server with modmail on`);
        return message.reply("I couldn't find a server we share that takes messages for staff. Message a moderator directly, or ask them to turn on modmail (`!set modmailon on`).");
      }
      if (!modmailOn(guild)) {
        console.warn(`[modmail] DM from ${uid}: modmail is off in ${guild.name}`);
        return message.reply(`**${guild.name}** isn't taking messages for staff right now. Please message a moderator directly.`);
      }
      await ctx.withGuild(guild, () => relayToModmail(message, guild));
    } catch (err) {
      console.warn(`[modmail] DM from ${uid}: ${err.message}`);
      // Tell staff too (e.g. "#modmail not found"), so a broken modmail doesn't go unnoticed.
      const g = open.data.threads[key('modmail', uid)]?.guildId ?? null;
      const guild = (g && client.guilds.get(g)) ?? (ctx.guildList().length === 1 ? home() : null);
      if (guild) {
        await ctx.withGuild(guild, () => ctx.log(guild, config.channels.automodLog, ctx.card({
          kind: 'danger', title: '📭 Modmail failed', summary: `<@${uid}> tried to message staff, but it didn't go through.`,
          details: [`⚠️ ${err.message}`, `Run \`${config.prefix}setup\` to create a missing modmail channel.`],
        }))).catch(() => {});
      }
      await message.reply("Sorry, I couldn't reach the staff team right now. Please try again later.").catch(() => {});
    }
  };

  // Staff replies inside a modmail thread are relayed to the member.
  client.on(Events.MessageCreate, async (message) => {
    if (!message.guildId || message.author.bot || ctx.isCommand(message.content)) return;
    const found = byThread(message.channelId);
    if (!found || found[1].kind !== 'modmail') return;
    if (message.content.startsWith('//')) return; // internal staff note
    const { userId } = found[1];
    try {
      const user = await client.users.resolve(userId);
      const guildName = client.guilds.get(found[1].guildId)?.name ?? 'Server';
      await user.send(`**${guildName} staff:** ${message.content}`.slice(0, 3900));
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
  ctx.ticketPanelCategories = categories;
  ctx.ticketLogAllowed = (guild, channelId, roleIds) => {
    const channel = guild.channels?.get?.(channelId);
    const overwrites = channel?.permissionOverwrites?.cache;
    if (channel?.type !== ChannelType.GuildText || !overwrites) return false;
    const hasView = (permissions) => (BigInt(permissions?.bitfield ?? permissions ?? 0) & P.ViewChannel) !== 0n;
    const everyone = overwrites.get(guild.id);
    if (!hasView(everyone?.deny) || hasView(everyone?.allow)) return false;
    return [...overwrites.values()].every((entry) => !hasView(entry.allow)
      || (entry.type === 0 && roleIds.includes(entry.id)) || (entry.type === 1 && entry.id === client.user?.id));
  };
  const ticketLog = (guild, setup) => setup?.logChannelId && ctx.ticketLogAllowed(guild, setup.logChannelId, setup.roleIds)
    ? setup.logChannelId : config.channels.modLog;
  const strip = (e) => (e ?? '').replace(/️/g, '');
  const categoryFor = (emoji) => [...categories(), LEGACY].find((c) => strip(c.emoji) === strip(emoji));
  /**
   * Private threads only show to their members, and a role ping doesn't add anyone. So add the staff
   * ourselves: everyone with the category's ping role or a staff role (config.roles.staff). Returns how many.
   */
  async function addStaff(guild, thread, cat, panelRoleIds) {
    const names = [cat.pingRole ?? config.modmail?.pingRole ?? 'Moderator', ...(config.roles?.staff ?? [])].filter(Boolean);
    const roleIds = new Set(panelRoleIds ?? names.map((n) => ctx.findRole(guild, n)?.id).filter(Boolean));
    if (!roleIds.size) return 0;
    const fetched = await guild.members.fetch?.({ limit: 1000 }).catch(() => null);
    const everyone = [...(fetched?.values?.() ?? guild.members.cache?.values?.() ?? [])];
    let added = 0;
    for (const m of everyone) {
      if (m.user?.bot || !m.roles?.cache) continue;
      if (![...m.roles.cache.keys()].some((id) => roleIds.has(id))) continue;
      await thread.members.add(m.id).then(() => { added++; }).catch((err) => console.warn(`[tickets] couldn't add staff ${m.id}: ${err.message}`));
    }
    return added;
  }

  const pingFor = (guild, cat) => {
    if (cat.pingRole === null) return undefined; // explicitly no ping
    const role = ctx.findRole(guild, cat.pingRole ?? config.modmail?.pingRole ?? 'Moderator');
    return role ? `<@&${role.id}>` : undefined;
  };

  async function postTicketPanel(channelId, cats, setup) {
      const panel = await client.channels.send(channelId, { embeds: [ctx.card({
        kind: 'info', title: '🎫 Need help from staff?',
        summary: `React below to open a **private ticket**. Only you and the staff team can see it.`,
        details: [
          ...cats.map((c) => `${c.emoji} **${c.name}**${c.description ? `: ${c.description}` : ''}`),
          '',
          `You can also just **DM ${client.user.username}** to reach staff.`,
        ],
      })] });
      try {
        for (const c of cats) await panel.react(c.emoji).catch((error) => {
          if (setup) throw error;
          console.warn(`[tickets] react ${c.emoji}: ${error.message}`);
        });
        if (setup) open.data.ticketPanels[panel.id] = { ...setup, categories: cats };
        else open.data.panels.push(panel.id);
        open.save();
        return panel;
      } catch (error) {
        if (setup) {
          delete open.data.ticketPanels[panel.id];
          await panel.delete?.().catch(() => {});
        }
        throw error;
      }
  }
  ctx.postTicketPanel = ({ guild, channelId, categoryEmojis, roleIds, logChannelId = null }) => {
    const available = categories();
    const selected = available.filter((category) => categoryEmojis.includes(category.emoji));
    if (!selected.length || selected.length !== new Set(categoryEmojis).size) throw new Error('Choose current ticket categories.');
    if (logChannelId && !ctx.ticketLogAllowed(guild, logChannelId, roleIds)) throw new Error('Choose a private log channel limited to the selected staff roles and the bot.');
    return postTicketPanel(channelId, selected, { guildId: guild.id, roleIds, logChannelId });
  };
  ctx.command({
    name: 'ticketpanel', category: 'Setup', perm: P.ManageGuild, usage: 'ticketpanel', description: 'post the "open a ticket" panel here',
    run: async ({ message }) => {
      await postTicketPanel(message.channelId, categories());
      ctx.markBotDeleted(message.id);
      await message.delete().catch(() => {});
    },
  });

  client.on(Events.MessageReactionAdd, async (p) => {
    if (!config.tickets?.enabled || p.userId === client.user.id) return;
    const setup = open.data.ticketPanels[p.messageId];
    if (!setup && !open.data.panels.includes(p.messageId)) return;
    const cat = setup ? setup.categories.find((category) => strip(category.emoji) === strip(p.emoji?.name)) : categoryFor(p.emoji?.name);
    if (!cat) return;
    const guild = client.guilds.get(p.reaction?.guildId);
    if (!guild || (setup && setup.guildId !== guild.id)) return;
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
    // Two quick reactions used to both pass the check above and open two tickets.
    if (ticketOpening.has(user.id)) return;
    ticketOpening.add(user.id);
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
      await addStaff(guild, thread, cat, setup?.roleIds);
      const intro = await client.channels.send(thread.id, {
        content: `<@${user.id}> ${setup ? '' : pingFor(guild, cat) ?? ''}`.trim(),
        embeds: [ctx.card({
          kind: 'info', title: `${cat.emoji} ${cat.name} ticket`, author: user,
          summary: `Hi <@${user.id}>! ${cat.intro ?? LEGACY.intro}`,
          details: ['🔒 Only you and staff can see this thread.', `✅ Sorted? React ${CLOSE} below to close it. Staff can also use \`${config.prefix}close\`.`],
          footer: `User ID ${user.id}`,
        })],
      });
      await intro?.react?.(CLOSE).catch(() => {});
      open.data.threads[key('ticket', user.id)] = { userId: user.id, threadId: thread.id, guildId: guild.id, kind: 'ticket', category: cat.name, openedAt: Date.now(),
        ...(setup?.logChannelId ? { logChannelId: setup.logChannelId, roleIds: setup.roleIds } : {}) };
      open.save();
      ctx.stat?.('ticketOpen');
      ctx.stat?.(`ticket:${cat.name}`);
      await ctx.log(guild, ticketLog(guild, setup), ctx.card({
        kind: 'info', title: `${cat.emoji} Ticket opened: ${cat.name}`, author: user, summary: `<@${user.id}> opened a **${cat.name}** ticket: <#${thread.id}>.`,
      }));
    } catch (err) {
      console.warn(`[tickets] ${err.message}`);
      await user.send("Sorry, I couldn't open a ticket right now. Please DM me instead and I'll pass it to staff.").catch(() => {});
    } finally {
      ticketOpening.delete(user.id);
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

  // Ticket close panel: after a ticket is closed, staff get these reaction "buttons" in the thread.
  const PANEL = { transcript: '📜', reopen: '🔓', delete: '⛔' };
  const isStaff = (m) => m?.permissions?.has(P.ModerateMembers);

  /** Final step for any thread: transcript (if not saved yet), archive, forget it, log it. */
  async function finishThread(guild, entryKey, entry, thread, moderator, reason) {
    let sent = entry.transcriptSaved ?? false;
    if (!sent) {
      sent = await sendTranscript(guild, thread, entry, moderator, reason).catch((err) => {
        console.warn(`[transcript] ${err.message}`);
        return false;
      });
    }
    if (sent && !entry.transcriptSaved) {
      entry.transcriptSaved = true;
      open.save();
    }
    await client.channels.send(thread.id, `⛔ Closed by <@${moderator.id}>: ${entry.closed?.reason ?? reason}${sent ? '' : ' (⚠️ transcript could not be saved)'}`).catch(() => {});
    if (!await ctx.closeThreadChannel(thread)) throw new Error('Could not archive the thread. Please retry closing it.');
    delete open.data.threads[entryKey];
    open.save();
    await ctx.log(guild, ticketLog(guild, entry), ctx.card({
      kind: 'create', title: `${entry.kind === 'modmail' ? '📬 Modmail' : '🎫 Ticket'} closed`, author: moderator.user,
      summary: `<@${moderator.id}> closed the ${entry.kind} with <@${entry.userId}>.`,
      details: [`📝 **Reason:** ${entry.closed?.reason ?? reason}`, `🧵 Thread: <#${thread.id}>`, sent ? `📜 Transcript in ${ctx.channelLabel(guild, config.modmail?.channel ?? 'modmail')}` : '⚠️ No transcript saved'],
    }));
    return sent;
  }

  /**
   * Closing. Modmail closes straight away (as before). A ticket instead:
   * 1. removes the member from the thread and tells them, 2. frees them to open a new ticket,
   * 3. leaves a staff panel in the thread: 📜 save transcript · 🔓 reopen · ⛔ close for good.
   */
  const closing = new Map();
  function closeThread(guild, threadId, closer, reason) {
    if (!closing.has(threadId)) {
      const pending = closeOpenThread(guild, threadId, closer, reason).finally(() => closing.delete(threadId));
      closing.set(threadId, pending);
    }
    return closing.get(threadId);
  }

  async function closeOpenThread(guild, threadId, closer, reason) {
    const found = byThread(threadId);
    if (!found) return false;
    const [entryKey, entry] = found;
    if (entry.closed) return false; // already waiting on the staff panel
    const thread = await client.channels.resolve(threadId);
    if (!thread) throw new Error('Could not resolve the support thread. Please retry closing it.');
    const user = await client.users.resolve(entry.userId).catch(() => null);
    if (entry.kind === 'modmail') {
      await finishThread(guild, entryKey, entry, thread, closer, reason);
      ctx.stat?.('modmailClose');
      await user?.send(`✅ Your conversation with the **${guild.name}** staff team was closed. (${reason})\nSend another message any time to start a new one.`).catch(() => {});
      return true;
    }

    const byMember = closer.id === entry.userId;
    const panel = await client.channels.send(threadId, { embeds: [ctx.card({
      kind: 'update', title: '🔒 Ticket closed',
      summary: `Closed by <@${closer.id}>${byMember ? ' (the member)' : ''}. <@${entry.userId}> has been removed from this thread.`,
      details: [
        `📝 **Reason:** ${reason}`,
        '',
        '**Staff controls** (react):',
        `${PANEL.transcript} Save a transcript to ${ctx.channelLabel(guild, config.modmail?.channel ?? 'modmail')}`,
        `${PANEL.reopen} Reopen: add the member back`,
        `${PANEL.delete} Close for good: save the transcript (if not done) and archive the thread`,
      ],
      footer: `User ID ${entry.userId}`,
    })] });
    try {
      await thread.members.remove(entry.userId);
    } catch (err) {
      if (!ctx.isGone(err)) {
        await panel?.delete?.().catch(() => {});
        throw err;
      }
    }
    for (const e of Object.values(PANEL)) await panel?.react?.(e).catch(() => {});
    // Free the member's ticket slot: keep this one under its own key while staff decide.
    delete open.data.threads[entryKey];
    open.data.threads[`closed:${threadId}`] = { ...entry, closed: { byId: closer.id, reason, at: Date.now() }, panelId: panel?.id ?? null };
    open.save();
    ctx.stat?.('ticketClose');
    await user?.send(`✅ Your **${entry.category ?? 'support'}** ticket in **${guild.name}** was closed${byMember ? '' : ` by staff (${reason})`}. React on the ticket panel any time to open a new one.`).catch(() => {});
    await ctx.log(guild, ticketLog(guild, entry), ctx.card({
      kind: 'update', title: '🔒 Ticket closed (waiting for staff)', author: closer.user,
      summary: `<@${closer.id}> closed the ticket with <@${entry.userId}>. Staff can save a transcript, reopen it, or close it for good in <#${threadId}>.`,
      details: [`📝 **Reason:** ${reason}`],
    }));
    return true;
  }
  ctx.closeSupportThread = closeThread;

  ctx.command({
    name: 'close', category: 'Moderation', perm: P.ModerateMembers, usage: 'close [reason]', description: 'close this modmail or ticket thread',
    run: async ({ message, guild, moderator, args }) => {
      const found = byThread(message.channelId);
      if (!found) return message.reply('This command only works inside a modmail or ticket thread.');
      if (found[1].closed) return message.reply(`This ticket is already closed. Use the reactions on the panel: ${PANEL.transcript} transcript, ${PANEL.reopen} reopen, ${PANEL.delete} close for good.`);
      await closeThread(guild, message.channelId, moderator, args.join(' ') || 'Resolved');
    },
  });

  client.on(Events.MessageReactionAdd, async (p) => {
    if (p.userId === client.user.id) return;
    const found = byThread(p.channelId);
    if (!found) return;
    const [entryKey, entry] = found;
    const emoji = p.emoji?.name;
    const guild = client.guilds.get(p.reaction?.guildId) ?? home();
    if (!guild) return;
    const undo = async () => {
      const m = await client.channels.fetchMessage(p.channelId, p.messageId).catch(() => null);
      await m?.removeReaction?.(emoji, p.userId).catch(() => {});
    };
    const member = await guild.members.resolve(p.userId).catch(() => null);

    // 🔒 on an open thread: staff, or the member who owns the ticket, can close it.
    if (emoji === CLOSE && !entry.closed) {
      const owner = entry.kind === 'ticket' && p.userId === entry.userId;
      if (!isStaff(member) && !owner) return undo();
      const reason = owner ? 'Closed by the member' : 'Closed with 🔒';
      await closeThread(guild, p.channelId, member ?? { id: p.userId }, reason).catch((err) => console.warn(`[close] ${err.message}`));
      // Clear their 🔒, or after a reopen clicking it would remove the old reaction instead of closing.
      await undo();
      return;
    }

    // Staff panel on a closed ticket.
    if (!entry.closed || p.messageId !== entry.panelId || !Object.values(PANEL).includes(emoji)) return;
    if (!isStaff(member)) return undo();
    const thread = await client.channels.resolve(p.channelId).catch(() => null);
    try {
      if (emoji === PANEL.transcript) {
        const ok = await sendTranscript(guild, thread, entry, member, entry.closed.reason);
        if (ok) {
          entry.transcriptSaved = true;
          open.save();
        }
        await client.channels.send(p.channelId, ok ? `📜 Transcript saved to ${ctx.channelLabel(guild, config.modmail?.channel ?? 'modmail')} by <@${p.userId}>.` : '⚠️ Could not save the transcript.');
        await undo(); // so it can be pressed again later
      } else if (emoji === PANEL.reopen) {
        if (open.data.threads[key('ticket', entry.userId)]) {
          await undo();
          return client.channels.send(p.channelId, `<@${entry.userId}> already has another open ticket, so this one can't be reopened.`);
        }
        await thread.members.add(entry.userId);
        delete open.data.threads[entryKey];
        // Forget "transcript saved": the conversation continues, so closing again needs a fresh one.
        const { closed: _closed, panelId: _panel, transcriptSaved: _saved, ...rest } = entry;
        open.data.threads[key('ticket', entry.userId)] = rest;
        open.save();
        await client.channels.send(p.channelId, `🔓 Reopened by <@${p.userId}>. Welcome back <@${entry.userId}>!`);
      } else if (emoji === PANEL.delete) {
        await finishThread(guild, entryKey, entry, thread, member, entry.closed.reason);
      }
    } catch (err) {
      console.warn(`[tickets] panel ${emoji}: ${err.message}`);
      await client.channels.send(p.channelId, `⚠️ That didn't work: ${err.message}`).catch(() => {});
    }
  });
}
