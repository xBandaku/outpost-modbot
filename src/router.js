// Command routing: reads "!name" / "/name", runs the command with its permission check, auto-delete
// and member lookup, suggests close matches for typos, and builds !help from every registered command.
import { PermissionFlags, Events, EmbedBuilder } from '@fluxerjs/core';
import { suggest, CLIENT_SLASH } from './commands.js';

export const PREV = '◀️';
export const NEXT = '▶️';
const HELP_PAGE_MS = 5 * 60e3; // arrows stop working 5 minutes after the last turn
const CATEGORY_LOOK = {
  General: { icon: '💬', color: 0x5865f2 }, Fun: { icon: '🎉', color: 0xeb459e },
  Moderation: { icon: '🛡️', color: 0xed4245 }, Setup: { icon: '⚙️', color: 0x57f287 },
};
const strip = (e) => String(e ?? '').replace(/️/g, ''); // "▶️" and "▶" are the same arrow

/**
 * Splits the command list into pages: one category per page, in a fixed order, and a long category
 * over several pages (an embed description holds 4,096 characters; pages stay well under that).
 * Returns [{ category, title, lines }].
 */
export function helpPages(commands, prefix = '!', maxChars = 1500) {
  const order = ['General', 'Fun', 'Moderation', 'Setup'];
  const byCategory = new Map();
  for (const c of commands) {
    const cat = c.category ?? 'General';
    if (!byCategory.has(cat)) byCategory.set(cat, []);
    byCategory.get(cat).push(`\`${prefix}${c.usage}\` ${c.description ?? ''}`.trim());
  }
  const rank = (cat) => (order.includes(cat) ? order.indexOf(cat) : order.length);
  const pages = [];
  for (const [cat, lines] of [...byCategory.entries()].sort(([a], [b]) => rank(a) - rank(b))) {
    let page = [];
    let part = 1;
    const flush = () => { if (page.length) pages.push({ category: cat, title: `${cat}${part > 1 ? ' (continued)' : ''}`, lines: page }); page = []; part++; };
    for (const line of lines) {
      if (page.length && [...page, line].join('\n').length > maxChars) flush();
      page.push(line);
    }
    flush();
  }
  return pages.length ? pages : [{ category: 'General', title: 'Help', lines: ['No commands available to you here.'] }];
}

export function setupRouter(ctx) {
  const { client, config } = ctx;
  // ---------- !help, built from every registered command ----------

  function helpFor(c) {
    const slash = config.slashCommands !== false && !CLIENT_SLASH.has(c.name) && config.prefix !== '/';
    const lines = [`**${config.prefix}${c.usage}**`, c.description ? `${c.description[0].toUpperCase()}${c.description.slice(1)}.` : null];
    if (slash) lines.push(`Also works as \`/${c.usage}\`.`);
    if (c.perm === 'owner') lines.push('🔒 Bot owners only.');
    else if (c.perm) lines.push(`🔒 Needs the **${permName(c.perm)}** permission.`);
    return lines.filter(Boolean).join('\n');
  }
  function permName(bit) {
    const entry = Object.entries(PermissionFlags).find(([, v]) => v === bit);
    return entry ? entry[0].replace(/([a-z])([A-Z])/g, '$1 $2') : 'staff';
  }

  ctx.command({
    name: 'help', usage: 'help [command|page|category]', description: 'this list (react ◀️ ▶️ to turn pages), or details for one command',
    run: async ({ message, moderator, args }) => {
      const usable = [...ctx.commands.values()].filter((c) => ctx.canUse(moderator, c)); // only what this person can use
      const pages = helpPages(usable, config.prefix);
      let start = 0;
      if (args[0]) {
        const wanted = args[0].replace(/^[!/]/, '').toLowerCase();
        const c = ctx.commands.get(wanted);
        if (c) return message.reply({ embeds: [commandEmbed(c)] });
        // "!help 3" opens page 3; "!help moderation" opens that category's first page.
        const byCategory = pages.findIndex((p) => p.category.toLowerCase() === wanted);
        if (/^\d{1,2}$/.test(wanted)) start = Math.min(Math.max(1, Number(wanted)), pages.length) - 1;
        else if (byCategory >= 0) start = byCategory;
        else {
          const close = suggest(wanted, [...ctx.commands.keys()]);
          return message.reply(`There's no \`${config.prefix}${wanted}\` command.${close.length ? ` Did you mean ${close.map((n) => `\`${config.prefix}${n}\``).join(', ')}?` : ''}`);
        }
      }
      const sent = await message.reply({ embeds: [pageEmbed(pages, start)] });
      if (pages.length > 1 && sent?.id) {
        helpSessions.set(sent.id, { pages, index: start, userId: message.author.id, channelId: message.channelId, expires: Date.now() + HELP_PAGE_MS });
        for (const e of [PREV, NEXT]) await sent.react?.(e).catch(() => {});
      }
    },
  });

  // ---------- !help pages: ◀️ / ▶️ reactions turn them (only for whoever asked) ----------
  const helpSessions = new Map(); // messageId -> { pages, index, userId, channelId, expires }
  /** One help page as an embed: category title and colour, the commands, tips, and the page number. */
  function pageEmbed(pages, i) {
    const p = pages[i];
    const look = CATEGORY_LOOK[p.category] ?? { icon: '📖', color: 0x99aab5 };
    const tips = `\`${config.prefix}help <command>\` shows details for one command.` +
      (config.slashCommands !== false ? ` Commands also work with \`/\` (e.g. \`/rank\`), except the app's own /kick, /ban, /nick and /me.` : '');
    const footer = pages.length > 1
      ? `Page ${i + 1}/${pages.length} · react ${PREV} ${NEXT} to turn pages · ${pages.map((x) => x.title).filter((t, n, a) => a.indexOf(t) === n && !t.includes('(')).join(' · ')}`
      : `${config.prefix}help <command> for details`;
    return new EmbedBuilder()
      .setTitle(`${look.icon} ${p.title}`)
      .setColor(look.color)
      .setDescription(`${p.lines.join('\n')}\n\n${tips}`)
      .setFooter({ text: footer });
  }
  /** "!help warn": one command as an embed. */
  function commandEmbed(c) {
    const look = CATEGORY_LOOK[c.category] ?? { icon: '📖', color: 0x99aab5 };
    return new EmbedBuilder().setTitle(`${look.icon} ${config.prefix}${c.name}`).setColor(look.color).setDescription(helpFor(c));
  }
  ctx.helpSessions = helpSessions;
  ctx.turnHelpPage = async (r) => {
    const s = helpSessions.get(r.messageId);
    if (!s || r.userId === client.user?.id) return false;
    if (Date.now() > s.expires) { helpSessions.delete(r.messageId); return false; }
    const emoji = strip(r.emoji?.name);
    const msg = await client.channels.fetchMessage(r.channelId ?? s.channelId, r.messageId).catch(() => null);
    const dir = emoji === strip(NEXT) ? 1 : emoji === strip(PREV) ? -1 : 0;
    // Take the reaction back off so the same arrow can be pressed again (needs Manage Messages; harmless without).
    await msg?.removeReaction?.(r.emoji?.name, r.userId).catch(() => {});
    if (!dir || r.userId !== s.userId) return false; // someone else's help: their reaction is just removed
    s.index = (s.index + dir + s.pages.length) % s.pages.length; // wraps around at both ends
    s.expires = Date.now() + HELP_PAGE_MS;
    await msg?.edit?.({ embeds: [pageEmbed(s.pages, s.index)] }).catch(() => {});
    return true;
  };
  client.on?.(Events.MessageReactionAdd, (r) => { ctx.turnHelpPage(r).catch(() => {}); });
  setInterval(() => { const now = Date.now(); for (const [id, s] of helpSessions) if (now > s.expires) helpSessions.delete(id); }, 60e3).unref?.();

  // ---------- message routing ----------

  async function handleCommand(message, guild, author, invocation) {
    const { name, args } = invocation;
    const command = ctx.commands.get(name);
    if (!command) return suggestCommand(message, author, name);

    // Auto-delete: the bot's replies to this command (and the command itself) vanish after N seconds,
    // except for commands whose output people want to keep reading (see autoDelete.keep).
    const ad = config.autoDelete ?? {};
    const secs = (ad.commandReplySeconds ?? 0) > 0 && !(ad.keep ?? []).includes(command.name) ? ad.commandReplySeconds : 0;
    // Replies quote the command message. If that message is already gone (deleted by someone, or by
    // a ban's message clean-up), quoting it fails; post a normal message instead so the result still shows.
    const original = message.reply.bind(message);
    message.reply = async (...a) => {
      let sent;
      try {
        sent = await original(...a);
      } catch (err) {
        if (err?.code !== 'UNKNOWN_MESSAGE' && err?.statusCode !== 404) throw err;
        sent = await client.channels.send(message.channelId, a[0]);
      }
      ctx.autoDelete(sent, secs);
      return sent;
    };
    if (secs > 0 && ad.deleteCommand) ctx.autoDelete(message, secs);
    if (!ctx.canUse(author, command)) {
      return message.reply("You don't have permission to use that command.");
    }

    let target = null;
    if (command.needsMember) {
      const id = ctx.targetId(message, args[0]);
      if (!id) return message.reply(`Usage: \`${config.prefix}${command.usage}\``);
      target = await guild.members.resolve(id).catch(() => null);
      if (!target) return message.reply("That user isn't in this server.");
    }

    try {
      await command.run({ message, guild, args, target, moderator: author, reason: args.slice(1).join(' ') || 'No reason given' });
    } catch (err) {
      console.error(`[command ${name}]`, err);
      await message.reply(`Something went wrong: ${err.message}`).catch(() => {});
    }
  }

  // A mistyped "!comand" gets a short "did you mean" that cleans itself up, only listing commands
  // this person may use. Very short or unknown words stay silent so "!!!" or "!lol" don't trigger it.
  async function suggestCommand(message, author, name) {
    if (!name || name.length < 3 || config.commandSuggestions === false) return;
    const usable = [...ctx.commands.values()].filter((c) => ctx.canUse(author, c)).map((c) => c.name);
    const close = suggest(name, usable);
    if (!close.length) return;
    const sent = await message.reply(`Did you mean ${close.map((n) => `\`${config.prefix}${n}\``).join(', ')}? (\`${config.prefix}help ${close[0]}\` for details)`).catch(() => null);
    ctx.autoDelete(sent, 20);
  }

  async function onMessage(message) {
    if (message.author.bot) return;
    if (!message.guildId) return ctx.onDirectMessage?.(message); // DMs go to modmail
    try {
      const guild = message.guild ?? (await message.resolveGuild());
      if (!guild) return;
      const author = message.member ?? (await guild.members.resolve(message.author.id));
      if (await ctx.onUserMessage(message, guild, author)) return; // automod removed it
      const invocation = ctx.parseCommand(message.content);
      if (invocation) await handleCommand(message, guild, author, invocation);
      else await ctx.onChatMessage?.(message, guild, author); // AI chat (off unless set up)
    } catch (err) {
      console.error('[messageCreate]', err);
    }
  }

  return { onMessage, handleCommand, suggestCommand, helpFor, pageEmbed };
}
