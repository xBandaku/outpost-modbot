// Scheduled announcements: one-off ("in 2h") or repeating ("every 1d"), saved so they survive restarts.
import { join } from 'node:path';
import { JsonFile } from '../jsonfile.js';
import { parseDuration, formatDuration, formatRemaining } from '../automod.js';
import { channelArg } from '../lockdown.js';

const MIN_REPEAT_MS = 10 * 60e3; // repeating posts no more often than every 10 minutes

/** Parses "in 2h #chan text" / "every 1d #chan text". Returns { repeat, ms, channelId, text } or an error string. */
export function parseSchedule(args) {
  const [mode, when, chan, ...rest] = args;
  if (mode !== 'in' && mode !== 'every') return 'Start with `in` (once) or `every` (repeating).';
  const ms = parseDuration(when);
  if (!ms) return 'Give a time like `30m`, `2h` or `1d`.';
  if (mode === 'every' && ms < MIN_REPEAT_MS) return 'Repeating announcements need at least `10m` between them.';
  const channelId = channelArg(chan);
  if (!channelId) return 'Mention the channel to post in, like #hangout.';
  const text = rest.join(' ').trim();
  if (!text) return 'Add the message to post.';
  return { repeat: mode === 'every', ms, channelId, text };
}

export function setupSchedule(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const store = new JsonFile(join(ctx.dataDir, 'schedules.json'), { next: 1, items: [] });
  const timers = new Map();

  function arm(item) {
    clearTimeout(timers.get(item.id));
    const delay = Math.min(Math.max(item.nextAt - Date.now(), 0), 2 ** 31 - 1);
    timers.set(item.id, setTimeout(() => fire(item).catch((e) => console.warn(`[schedule] #${item.id}: ${e.message}`)), delay));
    timers.get(item.id).unref?.();
  }

  async function fire(item) {
    if (Date.now() < item.nextAt) return arm(item); // long waits are split into chunks
    // A failed post (deleted channel, lost permission) must not stop the schedule: log it and carry on.
    await client.channels.send(item.channelId, item.text).catch((e) => console.warn(`[schedule] #${item.id} couldn't post: ${e.message}`));
    if (!store.data.items.includes(item)) return; // cancelled during the send
    if (item.repeat) {
      // Skip any runs missed while the bot was off instead of posting them all at once.
      while (item.nextAt <= Date.now()) item.nextAt += item.ms;
      store.save();
      arm(item);
    } else {
      store.data.items = store.data.items.filter((i) => i.id !== item.id);
      store.save();
      timers.delete(item.id);
    }
  }

  /** Items made before guildId was saved are matched by their channel instead. */
  const inGuild = (item, guild) => (item.guildId ? item.guildId === guild.id : !!guild.channels.get(item.channelId));

  ctx.command({
    name: 'schedule', category: 'Moderation', perm: P.ManageMessages, usage: 'schedule in|every 2h #channel message',
    description: 'post a message later, once or on repeat',
    run: async ({ message, guild, args }) => {
      const parsed = parseSchedule(args);
      if (typeof parsed === 'string') return message.reply(`${parsed}\nUsage: \`${config.prefix}schedule in 2h #hangout Game night starts soon!\``);
      // Only this server's channels: a channel ID from another server must not be postable from here.
      if (!guild.channels.get(parsed.channelId)) return message.reply("That channel isn't in this server.");
      // The raw message keeps formatting and line breaks that splitting into args would lose.
      const text = message.content.slice(message.content.indexOf(args[2]) + args[2].length).trim();
      const item = { id: store.data.next++, ...parsed, text, nextAt: Date.now() + parsed.ms, by: message.author.id, guildId: guild.id };
      store.data.items.push(item);
      store.save();
      arm(item);
      await message.reply(`🗓️ Scheduled **#${item.id}** for <#${item.channelId}> ${item.repeat ? `every **${formatDuration(item.ms)}**` : `in **${formatDuration(item.ms)}**`}.`);
    },
  });

  ctx.command({
    name: 'schedules', category: 'Moderation', perm: P.ManageMessages, usage: 'schedules', description: 'list scheduled announcements',
    run: async ({ message, guild }) => {
      const mine = store.data.items.filter((i) => inGuild(i, guild));
      if (!mine.length) return message.reply('Nothing is scheduled.');
      const lines = mine.map((i) => `\`#${i.id}\` <#${i.channelId}> · ${i.repeat ? `every ${formatDuration(i.ms)}` : 'once'} · next in **${formatRemaining(Math.max(60e3, i.nextAt - Date.now()))}**\n> ${i.text.slice(0, 80)}`);
      await message.reply(lines.join('\n'));
    },
  });

  ctx.command({
    name: 'unschedule', category: 'Moderation', perm: P.ManageMessages, usage: 'unschedule 3', description: 'cancel a scheduled announcement',
    run: async ({ message, guild, args }) => {
      const id = Number(String(args[0] ?? '').replace('#', ''));
      if (!store.data.items.some((i) => i.id === id && inGuild(i, guild))) return message.reply('No scheduled announcement with that number.');
      store.data.items = store.data.items.filter((i) => i.id !== id);
      store.save();
      clearTimeout(timers.get(id));
      timers.delete(id);
      await message.reply(`🗑️ Cancelled scheduled announcement **#${id}**.`);
    },
  });

  client.on('ready', () => store.data.items.forEach(arm));
}
