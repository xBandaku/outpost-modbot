// !remind: staff reminders ("!remind 2h check on the raid accounts"), delivered in the same channel
// (or by DM if that channel is gone). Saved to disk, so they survive restarts.
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';
import { parseDuration, formatDuration, formatRemaining } from '../automod.js';

const MAX_MS = 365 * 864e5;
const MAX_PER_PERSON = 10;
// Reminders repeat the author's words; never let them ping the whole server by accident.
export const defuse = (text) => text.replace(/@(everyone|here)/gi, '@​$1').replace(/<@&(\d+)>/g, '@role');

export function setupReminders(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const cfg = { perm: 'ModerateMembers', ...(config.reminders ?? {}) };
  const store = new JsonFile(join(ctx.dataDir, 'reminders.json'), { next: 1, reminders: [] });
  const timers = new Map();

  const mine = (userId) => store.data.reminders.filter((r) => r.userId === userId).sort((a, b) => a.at - b.at);
  const remove = (id) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    store.data.reminders = store.data.reminders.filter((r) => r.id !== id);
    store.save();
  };

  const delivering = new Set();
  async function deliver(r) {
    if (delivering.has(r.id) || !store.data.reminders.includes(r)) return;
    delivering.add(r.id);
    try {
      const ago = formatRemaining(Math.max(1000, Date.now() - r.createdAt));
      const text = `⏰ <@${r.userId}> reminder from ${ago} ago: ${defuse(r.text)}${r.messageUrl ? `\n${r.messageUrl}` : ''}`;
      let sent = await client.channels.send(r.channelId, text).then(() => true, () => false);
      if (!sent && store.data.reminders.includes(r)) {
        const user = await client.users.resolve(r.userId).catch(() => null);
        if (user && store.data.reminders.includes(r)) sent = await user.send(text).then(() => true, () => false);
      }
      if (sent) remove(r.id);
      else if (store.data.reminders.includes(r)) {
        r.retryAt = Date.now() + 60e3;
        store.save();
        schedule(r);
      }
    } finally {
      delivering.delete(r.id);
    }
  }

  function schedule(r) {
    const due = r.retryAt ?? r.at;
    clearTimeout(timers.get(r.id));
    const delay = Math.min(Math.max(due - Date.now(), 0), 2 ** 31 - 1); // re-check long ones in chunks
    const t = setTimeout(() => {
      if (Date.now() < due) return schedule(r);
      deliver(r).catch((e) => console.warn(`[remind] ${e.message}`));
    }, delay);
    t.unref?.();
    timers.set(r.id, t);
  }
  ctx.reminders = { store, deliver };

  const when = (t) => new Date(t).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

  ctx.command({
    name: 'remind', category: 'Moderation', perm: P[cfg.perm] ?? null, usage: 'remind 2h text',
    description: 'remind yourself here later (s/m/h/d, up to 365d)',
    run: async ({ message, guild, moderator, args }) => {
      const ms = parseDuration(args[0]);
      const text = args.slice(1).join(' ').trim();
      if (!ms || !text) return message.reply(`Usage: \`${config.prefix}remind 2h check on the new members\` (s, m, h or d)`);
      if (ms > MAX_MS) return message.reply('Reminders can be at most 365 days away.');
      if (mine(moderator.id).length >= MAX_PER_PERSON) return message.reply(`You already have ${MAX_PER_PERSON} reminders. Remove one with \`${config.prefix}unremind <number>\`.`);
      const r = {
        id: store.data.next++, userId: moderator.id, channelId: message.channelId, text: text.slice(0, 1000),
        createdAt: Date.now(), at: Date.now() + ms,
        messageUrl: message.id && guild ? ctx.messageUrl(guild.id, message.channelId, message.id) : null,
      };
      store.data.reminders.push(r);
      store.save();
      schedule(r);
      await message.reply(`⏰ Got it. I'll remind you in **${formatDuration(ms)}** (${when(r.at)}). Reminder #${r.id}.`);
    },
  });

  ctx.command({
    name: 'reminders', category: 'Moderation', perm: P[cfg.perm] ?? null, usage: 'reminders', description: 'list your reminders',
    run: async ({ message, moderator }) => {
      const list = mine(moderator.id);
      if (!list.length) return message.reply('You have no reminders.');
      await message.reply(`**Your reminders:**\n${list.map((r) => `\`#${r.id}\` ${when(r.at)} (in ${formatRemaining(r.at - Date.now())}): ${defuse(r.text).slice(0, 100)}`).join('\n')}`);
    },
  });

  ctx.command({
    name: 'unremind', category: 'Moderation', perm: P[cfg.perm] ?? null, usage: 'unremind 3', description: 'cancel one of your reminders',
    run: async ({ message, moderator, args }) => {
      const id = Number(String(args[0] ?? '').replace('#', ''));
      const r = store.data.reminders.find((x) => x.id === id && x.userId === moderator.id);
      if (!r) return message.reply(`You have no reminder #${args[0] ?? '?'}. See \`${config.prefix}reminders\`.`);
      remove(r.id);
      await message.reply(`🗑️ Cancelled reminder #${r.id}.`);
    },
  });

  client.on(Events.Ready, () => store.data.reminders.forEach(schedule)); // overdue ones go out straight away
}
