// Temporary roles: `!temprole @user <role> <duration>` gives a role and takes it back when the time is up,
// even across restarts. `!temproles` lists the running ones; `!temprole remove @user <role>` ends one early.
// Hierarchy is checked: the role must be below the bot's highest role, and below the moderator's
// (server owner and bot owners excepted).
import { join } from 'node:path';
import { PermissionFlags as P } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';
import { parseDuration, formatDuration } from '../automod.js';

const MAX_MS = 365 * 864e5;
const MAX_TIMER = 2 ** 31 - 1; // setTimeout's limit (~24.8 days); longer waits re-arm

/** The role from what was typed: a mention, an ID, or a name (which may contain spaces). */
export function findRole(guild, text) {
  const t = String(text ?? '').trim();
  const id = /^<@&(\d+)>$/.exec(t)?.[1] ?? (/^\d{15,}$/.test(t) ? t : null);
  if (id) return guild.roles?.get?.(id) ?? null;
  const name = t.replace(/^@/, '').toLowerCase();
  return guild.roles?.find?.((r) => r.name?.toLowerCase() === name) ?? null;
}

export function setupTempRoles(ctx, { now: clock = () => Date.now() } = {}) {
  const { client, config } = ctx;
  const store = new JsonFile(join(ctx.dataDir, 'temproles.json'), { items: [] });
  store.data.items ??= [];
  const timers = new Map(); // "guild:user:role" -> timeout
  const keyOf = (t) => `${t.guildId}:${t.userId}:${t.roleId}`;

  async function expire(entry) {
    timers.delete(keyOf(entry));
    const guild = client.guilds?.get?.(entry.guildId);
    let member;
    try {
      if (!guild && !client.readyAt) throw new Error('Waiting for guilds');
      member = guild && await guild.members.resolve(entry.userId);
      if (!store.data.items.includes(entry)) return false;
      if (member) await member.roles.remove(entry.roleId);
    } catch (err) {
      if (!ctx.isGone(err)) {
        if (store.data.items.includes(entry)) {
          const retry = setTimeout(() => expire(entry).catch(() => {}), 30e3);
          retry.unref?.();
          timers.set(keyOf(entry), retry);
        }
        return false;
      }
      member = null;
    }
    store.data.items = store.data.items.filter((item) => item !== entry);
    store.save();
    if (member) {
      await ctx.withGuild(guild, () => ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'update', title: '⏱️ Temporary role ended', author: member.user,
        summary: `<@${entry.userId}> no longer has <@&${entry.roleId}> (given by <@${entry.by}> for ${formatDuration(entry.ms ?? 0)}).`,
      }))).catch(() => {});
    }
    return true;
  }
  function schedule(entry) {
    clearTimeout(timers.get(keyOf(entry)));
    const left = entry.until - clock();
    const t = left > MAX_TIMER ? setTimeout(() => schedule(entry), MAX_TIMER) : setTimeout(() => expire(entry).catch(() => {}), Math.max(0, left));
    t.unref?.();
    timers.set(keyOf(entry), t);
  }
  ctx.tempRoleExpire = expire;
  // Restart: re-arm every running one (overdue ones end straight away).
  for (const entry of store.data.items) schedule(entry);

  const highest = (member) => (member ? ctx.highestPosition(member) : 0);

  ctx.command({
    name: 'temprole', category: 'Moderation', perm: P.ManageRoles, usage: 'temprole @user <role> <duration> | remove @user <role>',
    description: 'give a role for a while (s/m/h/d, up to 365d); it is taken back automatically',
    run: async ({ message, guild, args, moderator }) => {
      const removing = /^(remove|end|stop)$/i.test(args[0] ?? '');
      const a = removing ? args.slice(1) : args;
      const userId = ctx.targetId(message, a[0]);
      const ms = removing ? null : parseDuration(a.at(-1));
      const roleText = removing ? a.slice(1).join(' ') : a.slice(1, -1).join(' ');
      if (!userId || !roleText || (!removing && !ms)) return message.reply(`Usage: \`${config.prefix}temprole @user <role> <duration>\` (e.g. \`2h\`, \`7d\`) or \`${config.prefix}temprole remove @user <role>\`.`);
      const role = findRole(guild, roleText);
      if (!role) return message.reply(`I can't find a role called **${roleText}**.`);

      if (removing) {
        const entry = store.data.items.find((t) => t.guildId === guild.id && t.userId === userId && t.roleId === role.id);
        if (!entry) return message.reply(`<@${userId}> has no temporary **${role.name}**.`);
        clearTimeout(timers.get(keyOf(entry)));
        entry.until = Math.min(entry.until, clock());
        store.save();
        if (!await expire(entry)) return message.reply('Role removal is pending. I will retry.');
        return message.reply(`⏱️ Ended <@${userId}>'s temporary **${role.name}**.`);
      }
      if (ms > MAX_MS) return message.reply('That\'s too long: the most is 365d.');
      const member = await guild.members.resolve(userId).catch(() => null);
      if (!member) return message.reply("That user isn't in this server.");
      const me = guild.members.me ?? (await guild.members.fetchMe?.().catch(() => null));
      if (role.id === guild.id || role.managed) return message.reply("That role can't be given out.");
      if (me && (role.position ?? 0) >= highest(me)) return message.reply(`**${role.name}** is at or above my highest role, so I can't give it. Move the bot's role higher.`);
      const privileged = moderator?.id === guild.ownerId || ctx.isBotOwner(moderator);
      if (!privileged && (role.position ?? 0) >= highest(moderator)) return message.reply(`**${role.name}** is at or above your highest role.`);

      const already = member.roles?.has?.(role.id);
      if (!already) {
        const ok = await member.roles.add(role.id).then(() => true).catch(() => false);
        if (!ok) return message.reply(`I couldn't give **${role.name}**. The bot needs Manage roles.`);
      }
      const entry = { guildId: guild.id, userId, roleId: role.id, until: clock() + ms, ms, by: message.author.id };
      store.data.items = store.data.items.filter((t) => keyOf(t) !== keyOf(entry)).concat(entry);
      store.save();
      schedule(entry);
      const until = `<t:${Math.floor(entry.until / 1000)}:R>`;
      await message.reply(`⏱️ <@${userId}> has **${role.name}** for **${formatDuration(ms)}** (ends ${until}).${already ? ' They already had it, so it will be taken away then.' : ''}`);
      await ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'create', title: '⏱️ Temporary role given', author: member.user,
        summary: `<@${message.author.id}> gave <@${userId}> <@&${role.id}> for **${formatDuration(ms)}** (ends ${until}).`,
      })).catch(() => {});
    },
  });

  ctx.command({
    name: 'temproles', category: 'Moderation', perm: P.ManageRoles, usage: 'temproles', description: 'running temporary roles in this server',
    run: async ({ message, guild }) => {
      const list = store.data.items.filter((t) => t.guildId === guild.id).sort((a, b) => a.until - b.until);
      if (!list.length) return message.reply('No temporary roles are running.');
      await message.reply({ embeds: [ctx.card({
        kind: 'info', title: `⏱️ Temporary roles (${list.length})`,
        summary: list.slice(0, 25).map((t) => `<@${t.userId}> · <@&${t.roleId}> · ends <t:${Math.floor(t.until / 1000)}:R>`).join('\n'),
      })] });
    },
  });
}
