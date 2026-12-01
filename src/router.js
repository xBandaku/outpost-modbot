// Command routing: reads "!name" / "/name", runs the command with its permission check, auto-delete
// and member lookup, suggests close matches for typos, and builds !help from every registered command.
import { PermissionFlags } from '@fluxerjs/core';
import { suggest, CLIENT_SLASH } from './commands.js';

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
    name: 'help', usage: 'help [command]', description: 'this list, or details for one command',
    run: async ({ message, moderator, args }) => {
      if (args[0]) {
        const wanted = args[0].replace(/^[!/]/, '').toLowerCase();
        const c = ctx.commands.get(wanted);
        if (c) return message.reply(helpFor(c));
        const close = suggest(wanted, [...ctx.commands.keys()]);
        return message.reply(`There's no \`${config.prefix}${wanted}\` command.${close.length ? ` Did you mean ${close.map((n) => `\`${config.prefix}${n}\``).join(', ')}?` : ''}`);
      }
      const byCategory = new Map();
      for (const c of ctx.commands.values()) {
        if (!ctx.canUse(moderator, c)) continue; // only show what this person can use
        if (!byCategory.has(c.category)) byCategory.set(c.category, []);
        byCategory.get(c.category).push(`\`${config.prefix}${c.usage}\` ${c.description}`);
      }
      const order = ['General', 'Fun', 'Moderation', 'Setup'];
      const sections = [...byCategory.entries()]
        .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
        .map(([cat, lines]) => `**${cat}**\n${lines.join('\n')}`);
      // Outpost caps a message at 4,000 characters; send the list in chunks so new commands can't break it.
      const chunks = [''];
      for (const section of sections) {
        if (chunks.at(-1).length + section.length + 2 > 1900) chunks.push('');
        chunks[chunks.length - 1] += (chunks.at(-1) ? '\n\n' : '') + section;
      }
      chunks[chunks.length - 1] += `\n\n\`${config.prefix}help <command>\` shows details for one command.` +
        (config.slashCommands !== false ? ` Commands also work with \`/\` (e.g. \`/rank\`), except the app's own /kick, /ban, /nick and /me.` : '');
      await message.reply(chunks[0]);
      for (const extra of chunks.slice(1)) await client.channels.send(message.channelId, extra);
    },
  });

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

  return { onMessage, handleCommand, suggestCommand, helpFor };
}
