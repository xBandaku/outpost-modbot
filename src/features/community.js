// Community extras:
// - Birthdays: !birthday 03-14 saves yours; on the day the bot posts a shout-out and (optionally) gives a
//   Birthday role for 24 hours. !birthdays lists the next ones.
// - Counting: in #counting every message must be the next number, and nobody counts twice in a row.
//   Wrong messages are deleted (needs Manage Messages there); the count is kept, not reset.
// - !stars: whose posts got the most starboard stars this month (or all time).
// - !levelreward: set which role each level unlocks, per server, without editing config.json.
import { join } from 'node:path';
import { Events, PermissionFlags as P } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';

export const BIRTHDAY_DEFAULTS = { enabled: true, channel: null, role: 'Birthday', hour: 9 };
export const COUNTING_DEFAULTS = { enabled: true, channel: 'counting' };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** "03-14", "3/14", "14 march", "March 14", "mar 14th" → "03-14", or null. Numbers are month first. */
export function parseBirthday(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(/(st|nd|rd|th)\b/g, '');
  let m;
  let d;
  let r;
  if ((r = /^(\d{1,2})[-/.](\d{1,2})$/.exec(t))) [m, d] = [Number(r[1]), Number(r[2])];
  else if ((r = /^([a-z]+)\.?\s+(\d{1,2})$/.exec(t))) [m, d] = [MONTHS.indexOf(r[1].slice(0, 3)) + 1, Number(r[2])];
  else if ((r = /^(\d{1,2})\s+([a-z]+)\.?$/.exec(t))) [m, d] = [MONTHS.indexOf(r[2].slice(0, 3)) + 1, Number(r[1])];
  else return null;
  if (!(m >= 1 && m <= 12) || !(d >= 1 && d <= DAYS_IN[m - 1])) return null;
  return `${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
export const prettyBirthday = (md) => { const [m, d] = md.split('-').map(Number); return `${MONTHS[m - 1][0].toUpperCase()}${MONTHS[m - 1].slice(1)} ${d}`; };
const monthDay = (date) => `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** Days from `date` until the next `md` (0 = today). Feb 29 birthdays count as Feb 28 in other years. */
export function daysUntil(md, date) {
  const [m, d] = md.split('-').map(Number);
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  for (let y = start.getFullYear(); y <= start.getFullYear() + 1; y++) {
    const leap = new Date(y, 1, 29).getMonth() === 1;
    const day = m === 2 && d === 29 && !leap ? 28 : d;
    const next = new Date(y, m - 1, day);
    if (next >= start) return Math.round((next - start) / 864e5);
  }
  return 365;
}

/** Is this the next number? Returns { ok, number } (number is null when it isn't a plain number). */
export function checkCount(content, state, userId) {
  const text = String(content ?? '').trim();
  if (!/^\d{1,9}$/.test(text)) return { ok: false, number: null, why: 'numbers only' };
  const n = Number(text);
  if (n !== (state.count ?? 0) + 1) return { ok: false, number: n, why: `the next number is **${(state.count ?? 0) + 1}**` };
  if (state.lastUserId === userId) return { ok: false, number: n, why: 'let someone else count the next one' };
  return { ok: true, number: n };
}

export function setupCommunity(ctx, { now: clock = () => Date.now() } = {}) {
  const { client, config } = ctx;
  const bday = () => ({ ...BIRTHDAY_DEFAULTS, ...(config.birthdays ?? {}) });
  const counting = () => ({ ...COUNTING_DEFAULTS, ...(config.counting ?? {}) });
  const store = new JsonFile(join(ctx.dataDir, 'community.json'), { birthdays: {}, announced: {}, roles: [], counting: {}, stars: {} });
  for (const k of ['birthdays', 'announced', 'counting', 'stars', 'sticky']) store.data[k] ??= {};
  store.data.roles ??= [];

  // ---------- birthdays ----------
  const birthdayChannel = (guild) => {
    const b = bday();
    for (const name of [b.channel, 'general', 'hangout', 'chat', config.welcome?.channel]) {
      const ch = name && ctx.findChannel(guild, name);
      if (ch) return ch;
    }
    return null;
  };
  ctx.birthdayChannel = birthdayChannel;

  ctx.command({
    name: 'birthday', category: 'Fun', usage: 'birthday 03-14 | remove',
    description: 'save your birthday (month-day) for a shout-out on the day',
    run: async ({ message, guild, args }) => {
      const mine = (store.data.birthdays[guild.id] ??= {});
      const id = message.author.id;
      if (!args.length) return message.reply(mine[id] ? `🎂 Your birthday is saved as **${prettyBirthday(mine[id])}**. Change it with \`${config.prefix}birthday 03-14\` or \`${config.prefix}birthday remove\`.` : `Tell me your birthday: \`${config.prefix}birthday 03-14\` (month-day) or \`${config.prefix}birthday 14 March\`. Only the day is saved, never the year.`);
      if (/^(remove|delete|clear|off)$/i.test(args[0])) {
        delete mine[id];
        store.save();
        return message.reply('🗑️ Your birthday was removed.');
      }
      const md = parseBirthday(args.join(' '));
      if (!md) return message.reply(`I couldn't read that. Use month-day like \`03-14\`, or \`14 March\`.`);
      mine[id] = md;
      store.save();
      const days = daysUntil(md, new Date(clock()));
      await message.reply(`🎂 Saved: **${prettyBirthday(md)}**. ${days === 0 ? 'That\'s today! 🎉' : `That's in ${days} day${days === 1 ? '' : 's'}.`}`);
    },
  });

  ctx.command({
    name: 'birthdays', category: 'Fun', usage: 'birthdays', description: 'the next 10 birthdays in this server',
    run: async ({ message, guild }) => {
      const today = new Date(clock());
      const list = Object.entries(store.data.birthdays[guild.id] ?? {})
        .map(([userId, md]) => ({ userId, md, days: daysUntil(md, today) }))
        .sort((a, b) => a.days - b.days).slice(0, 10);
      if (!list.length) return message.reply(`No birthdays saved yet. Add yours with \`${config.prefix}birthday 03-14\`.`);
      await message.reply({ embeds: [ctx.card({
        kind: 'info', title: '🎂 Upcoming birthdays',
        summary: list.map((b) => `**${prettyBirthday(b.md)}** · <@${b.userId}>${b.days === 0 ? ' · 🎉 today!' : ` · in ${b.days} day${b.days === 1 ? '' : 's'}`}`).join('\n'),
      })] });
    },
  });

  /** Posts today's birthdays (once a year per person) and takes yesterday's birthday roles back. */
  async function birthdayTick(now = clock()) {
    const date = new Date(now);
    for (const r of [...store.data.roles]) {
      if (r.until > now) continue;
      const guild = client.guilds?.get?.(r.guildId);
      const member = guild && (await guild.members.resolve?.(r.userId).catch(() => null));
      await member?.roles?.remove?.(r.roleId).catch(() => {});
      store.data.roles = store.data.roles.filter((x) => x !== r);
      store.save();
    }
    let posted = 0;
    for (const guild of ctx.guildList()) {
      await ctx.withGuild(guild, async () => {
        const b = bday();
        if (!b.enabled || date.getHours() < Number(b.hour)) return;
        const today = monthDay(date);
        const leapFallback = today === '02-28' && new Date(date.getFullYear(), 1, 29).getMonth() !== 1; // no Feb 29 this year
        const done = (store.data.announced[guild.id] ??= {});
        const due = Object.entries(store.data.birthdays[guild.id] ?? {})
          .filter(([userId, md]) => (md === today || (leapFallback && md === '02-29')) && done[userId] !== date.getFullYear());
        if (!due.length) return;
        const channel = birthdayChannel(guild);
        if (!channel) return;
        const role = b.role ? ctx.findRole(guild, b.role) : null;
        for (const [userId] of due) {
          const member = await guild.members.resolve?.(userId).catch(() => null);
          if (!member) { done[userId] = date.getFullYear(); continue; } // left the server
          await client.channels.send(channel.id, `🎂 Happy birthday <@${userId}>! 🎉 Have a great day!`).catch(() => {});
          if (role && !member.roles?.has?.(role.id)) {
            const ok = await member.roles.add(role.id).then(() => true).catch(() => false);
            if (ok) store.data.roles.push({ guildId: guild.id, userId, roleId: role.id, until: now + 864e5 });
          }
          done[userId] = date.getFullYear();
          posted++;
        }
        store.save();
      }).catch((e) => console.warn(`[birthdays] ${e.message}`));
    }
    return posted;
  }
  ctx.birthdayTick = birthdayTick;
  setInterval(() => birthdayTick().catch(() => {}), 15 * 60e3).unref?.();
  setTimeout(() => birthdayTick().catch(() => {}), 90e3).unref?.();

  // ---------- counting ----------
  const countLocks = new Map(); // guildId -> tail promise, so two quick messages are checked in order
  async function onCount(message) {
    if (!message.guildId || message.author?.bot || ctx.isCommand?.(message.content)) return false; // "!counting" there runs, isn't deleted
    const c = counting();
    if (!c.enabled) return false;
    const guild = message.guild ?? (await message.resolveGuild?.().catch(() => null));
    const channel = guild && ctx.findChannel(guild, c.channel);
    if (!channel || channel.id !== message.channelId) return false;
    const state = (store.data.counting[guild.id] ??= { count: 0, lastUserId: null, best: 0 });
    const verdict = checkCount(message.content, state, message.author.id);
    if (!verdict.ok) {
      const deleted = await message.delete?.().then(() => true).catch(() => false);
      if (!deleted) {
        // No Manage Messages here: mark it instead of posting a note for every wrong number.
        await message.react?.('❌').catch(() => {});
        return true;
      }
      const note = await client.channels.send(message.channelId, `❌ <@${message.author.id}> ${verdict.why}.`).catch(() => null);
      ctx.autoDelete?.(note, 6);
      return true;
    }
    state.count = verdict.number;
    state.lastUserId = message.author.id;
    if (state.count > (state.best ?? 0)) state.best = state.count;
    store.save();
    if (state.count % 100 === 0) await message.react?.('🎉').catch(() => {});
    return true;
  }
  ctx.onCount = (message) => {
    const key = message.guildId ?? 'dm';
    const run = (countLocks.get(key) ?? Promise.resolve()).then(() => onCount(message));
    const tail = run.catch(() => {});
    countLocks.set(key, tail);
    return run;
  };
  client.on?.(Events.MessageCreate, (message) => { ctx.onCount(message).catch((e) => console.warn(`[counting] ${e.message}`)); });

  ctx.command({
    name: 'counting', category: 'Fun', usage: 'counting', description: 'where the count is in #counting, and the record',
    run: async ({ message, guild }) => {
      const c = counting();
      const ch = ctx.findChannel(guild, c.channel);
      const s = store.data.counting[guild.id] ?? { count: 0, best: 0 };
      if (!ch) return message.reply(`There's no ${ctx.channelLabel(guild, c.channel)} channel yet. Create one and start at 1, or pick one with \`${config.prefix}set countingchannel #channel\`.`);
      await message.reply(`🔢 The count in <#${ch.id}> is **${s.count}** (next: **${s.count + 1}**). Record: **${s.best ?? s.count}**.`);
    },
  });

  // ---------- !stars ----------
  ctx.onStar = ({ guildId, authorId, messageId, count }) => {
    const g = (store.data.stars[guildId] ??= {});
    const prev = g[messageId];
    g[messageId] = { authorId, count: Math.max(count, prev?.count ?? 0), at: prev?.at ?? clock() };
    store.save();
  };
  ctx.command({
    name: 'stars', category: 'Fun', usage: 'stars [all]', description: 'whose posts got the most starboard stars this month',
    run: async ({ message, guild, args }) => {
      const all = /^all$/i.test(args[0] ?? '');
      const d = new Date(clock());
      const since = all ? 0 : new Date(d.getFullYear(), d.getMonth(), 1).getTime();
      const totals = new Map();
      for (const s of Object.values(store.data.stars[guild.id] ?? {})) {
        if (s.at < since) continue;
        const t = totals.get(s.authorId) ?? { stars: 0, posts: 0 };
        t.stars += s.count;
        t.posts += 1;
        totals.set(s.authorId, t);
      }
      const top = [...totals.entries()].sort((a, b) => b[1].stars - a[1].stars).slice(0, 10);
      const when = all ? 'all time' : d.toLocaleString('en-GB', { month: 'long', year: 'numeric' });
      if (!top.length) return message.reply(`No starboard posts ${all ? 'yet' : 'this month'}. React ${config.starboard?.emoji ?? '⭐'} to posts you like!`);
      const medals = ['🥇', '🥈', '🥉'];
      await message.reply({ embeds: [ctx.card({
        kind: 'info', title: `⭐ Most starred: ${when}`,
        summary: top.map(([id, t], i) => `${medals[i] ?? `\`#${i + 1}\``} <@${id}> · **${t.stars}** star${t.stars === 1 ? '' : 's'} on ${t.posts} post${t.posts === 1 ? '' : 's'}`).join('\n'),
        footer: all ? `${config.prefix}stars for this month` : `${config.prefix}stars all for all time`,
      })] });
    },
  });

  // ---------- sticky messages ----------
  // A channel's sticky note is re-posted at the bottom after people talk, once things go quiet for a few
  // seconds (so a busy chat doesn't make the bot post after every single message).
  const stickyOf = (g) => (store.data.sticky[g] ??= {});
  const stickyTimers = new Map(); // channelId -> pending re-post
  async function repostSticky(guildId, channelId) {
    const s = stickyOf(guildId)[channelId];
    if (!s) return null;
    if (s.messageId) await client.channels.fetchMessage?.(channelId, s.messageId).then((m) => m?.delete?.()).catch(() => {});
    const sent = await client.channels.send(channelId, { embeds: [ctx.card({ kind: 'info', title: '📌 Pinned note', summary: s.text, footer: 'Stays at the bottom of this channel' })] }).catch(() => null);
    if (sent) { s.messageId = sent.id; store.save(); }
    return sent;
  }
  ctx.repostSticky = repostSticky;
  ctx.onStickyMessage = (message, delayMs = 8000) => {
    if (!message.guildId || message.author?.bot || ctx.isCommand?.(message.content)) return false; // !sticky posts it itself
    const s = store.data.sticky[message.guildId]?.[message.channelId];
    if (!s) return false;
    clearTimeout(stickyTimers.get(message.channelId));
    const t = setTimeout(() => { stickyTimers.delete(message.channelId); repostSticky(message.guildId, message.channelId).catch(() => {}); }, delayMs);
    t.unref?.();
    stickyTimers.set(message.channelId, t);
    return true;
  };
  client.on?.(Events.MessageCreate, (message) => { ctx.onStickyMessage(message); });

  ctx.command({
    name: 'sticky', category: 'Moderation', perm: P.ManageMessages, usage: 'sticky <text> | remove',
    description: 'keep a note at the bottom of this channel',
    run: async ({ message, guild, args }) => {
      const mine = stickyOf(guild.id);
      const current = mine[message.channelId];
      if (!args.length) return message.reply(current ? `📌 This channel's sticky note:\n> ${current.text.slice(0, 300)}\n\`${config.prefix}sticky remove\` takes it away.` : `\`${config.prefix}sticky <text>\` keeps a note at the bottom of this channel.`);
      if (/^(remove|off|delete|clear)$/i.test(args[0])) {
        if (!current) return message.reply('This channel has no sticky note.');
        if (current.messageId) await client.channels.fetchMessage?.(message.channelId, current.messageId).then((m) => m?.delete?.()).catch(() => {});
        delete mine[message.channelId];
        store.save();
        return message.reply('🗑️ Sticky note removed.');
      }
      const text = message.content.slice(message.content.toLowerCase().indexOf('sticky') + 6).trim().slice(0, 1500);
      if (current?.messageId) await client.channels.fetchMessage?.(message.channelId, current.messageId).then((m) => m?.delete?.()).catch(() => {});
      mine[message.channelId] = { text, messageId: null, by: message.author.id };
      store.save();
      await repostSticky(guild.id, message.channelId);
    },
  });

  // ---------- !levelreward ----------
  ctx.command({
    name: 'levelreward', category: 'Setup', perm: P.ManageGuild, usage: 'levelreward <level> <role> | remove <level>',
    description: 'set which role a level unlocks (no argument lists them)',
    run: async ({ message, guild, args }) => {
      const rewards = [...(config.leveling?.rewards ?? [])].sort((a, b) => a.level - b.level);
      const list = () => (rewards.length ? rewards.map((r) => `**Level ${r.level}** → ${ctx.findRole(guild, r.role) ? `<@&${ctx.findRole(guild, r.role).id}>` : `${r.role} ⚠️ *(no such role)*`}`).join('\n') : 'No level rewards yet.');
      if (!args.length) return message.reply({ embeds: [ctx.card({ kind: 'info', title: '⬆️ Level rewards', summary: list(), footer: `${config.prefix}levelreward 10 Regular · ${config.prefix}levelreward remove 10` })] });
      if (!ctx.settings) return message.reply('Per-server settings are not available.');
      const removing = /^(remove|delete)$/i.test(args[0]);
      const level = Number.parseInt(removing ? args[1] : args[0], 10);
      if (!Number.isInteger(level) || level < 1 || level > 500) return message.reply('Give a level from 1 to 500.');
      let next;
      if (removing) {
        next = rewards.filter((r) => r.level !== level);
        if (next.length === rewards.length) return message.reply(`There's no reward at level ${level}.`);
      } else {
        const text = args.slice(1).join(' ').trim();
        const id = /^<@&(\d+)>$/.exec(text)?.[1];
        const role = id ? guild.roles?.get?.(id) : ctx.findRole(guild, text.replace(/^@/, ''));
        if (!role) return message.reply(`I can't find a role called **${text || '?'}**. Create it first, then try again.`);
        next = [...rewards.filter((r) => r.level !== level), { level, role: role.name }].sort((a, b) => a.level - b.level);
      }
      ctx.settings.set(guild.id, 'leveling.rewards', next, { by: message.author?.id, channelId: message.channelId, source: '!levelreward' });
      rewards.splice(0, rewards.length, ...next);
      await message.reply({ embeds: [ctx.card({ kind: 'create', title: '⬆️ Level rewards updated', summary: list(), footer: 'Members get a reward the next time they level up to or past it.' })] });
    },
  });
}
