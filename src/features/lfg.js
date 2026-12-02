// !lfg: "looking for group" posts. Creates a post in the #looking-for-group forum (or a message, if
// that channel is a normal text channel) and pings the game's role, so the people who play it see it.
// One post per person every 10 minutes, so it can't be used to spam pings.
import { PermissionFlags } from '@fluxerjs/core';
import { plainName } from '../autosetup.js';

export const LFG_DEFAULTS = { enabled: true, channel: 'looking-for-group', cooldownMinutes: 10, pingRoles: true };
const FORUM = 15;
const JOIN = '✋';

/** Role names that are never games: notification, status and member-level roles. !lfg must never ping these. */
// Whole words only, so games like "Modern Warfare" or "Robocraft" still count.
export const NOT_GAME = /\b(?:free[- ]?games?|alerts?|supporters?|creators?|bots?|pings?|muted?|members?|trusted|verified|giveaways?|updates?|polls?|announcements?|boosters?|staff|mods?|moderators?|admins?|owners?)\b/i;

/** Roles that look like game roles: not staff, not able to manage messages, not a notification/status role. */
export function gameRoles(roles, staff = []) {
  return roles.filter((r) => r.name !== '@everyone' && !staff.includes(r.name)
    && !(BigInt(r._permissions ?? 0) & PermissionFlags.ManageMessages) && !NOT_GAME.test(r.name));
}

/** The game role that best matches what someone typed ("ark", "dune", "once human"), or null. */
export function findGameRole(roles, query, exclude = []) {
  const q = plainName(query);
  if (q.length < 2) return null;
  const qTokens = q.split('-').filter(Boolean);
  const skip = new Set(exclude.map((n) => n.toLowerCase()));
  const candidates = roles.filter((r) => r.name !== '@everyone' && !skip.has(r.name.toLowerCase()) && !NOT_GAME.test(r.name));
  const scored = candidates.map((r) => {
    const p = plainName(r.name);
    const tokens = p.split('-').filter(Boolean);
    const score = p === q ? 3 : p.startsWith(q) ? 2 : qTokens.every((t) => tokens.includes(t)) ? 1 : 0;
    return { r, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  return scored[0]?.r ?? null;
}

export function setupLfg(ctx) {
  const { client, config } = ctx;
  const opts = ctx.live(() => ({ ...LFG_DEFAULTS, ...(config.lfg ?? {}) }));
  const last = new Map(); // guild:user -> time

  ctx.command({
    name: 'lfg', usage: 'lfg <game> [players] [note]', category: 'Fun',
    description: 'looking for group: posts in #looking-for-group and pings the game role',
    run: async ({ message, guild, args, moderator }) => {
      if (!opts.enabled) return message.reply('LFG posts are turned off on this server.');
      const roles = [...(guild.roles?.values?.() ?? [])];
      const staff = (config.roles?.staff ?? []);
      if (!args.length || args[0].toLowerCase() === 'games') {
        const games = gameRoles(roles, staff);
        return message.reply(`Usage: \`${config.prefix}lfg <game> [players] [note]\`, e.g. \`${config.prefix}lfg ark 3 boss run tonight\`.${games.length ? `\nGames with a role to ping: ${games.map((r) => r.name).join(', ')}` : ''}`);
      }
      const key = `${guild.id}:${message.author.id}`;
      const wait = opts.cooldownMinutes * 60e3 - (Date.now() - (last.get(key) ?? 0));
      if (wait > 0 && !ctx.isExempt?.(moderator)) return message.reply(`You can post another LFG in ${Math.ceil(wait / 60e3)} min.`);
      const channel = ctx.findChannel(guild, opts.channel);
      if (!channel) return message.reply(`There's no ${ctx.channelLabel(guild, opts.channel)} channel. Pick one with \`${config.prefix}set lfgchannel #channel\`.`);

      // "!lfg once human 3 tonight": the game is everything before the first number (or the first word).
      const numAt = args.findIndex((a) => /^\d{1,2}$/.test(a));
      const gameWords = numAt > 0 ? args.slice(0, numAt) : [args[0]];
      const players = numAt > 0 ? Math.min(99, Number(args[numAt])) : null;
      const note = (numAt > 0 ? args.slice(numAt + 1) : args.slice(1)).join(' ').replace(/@(everyone|here)/gi, '@\u200b$1').slice(0, 300);
      // Only roles that pass the game-role filter (no staff, mod-power or bot-managed roles) can be pinged.
      const role = findGameRole(gameRoles(roles, staff).filter((r) => !r.managed), gameWords.join(' '), staff);
      const game = role ? role.name.replace(/^[^\p{L}\p{N}]+/u, '').trim() : gameWords.join(' ');
      const who = message.member?.displayName ?? message.author.globalName ?? message.author.username;
      const ping = role && opts.pingRoles ? `<@&${role.id}> ` : '';
      const text = `${ping}**${who}** is looking for ${players ? `**${players}** more` : 'people'} to play **${game}**.${note ? `\n> ${note}` : ''}\nReact ${JOIN} to join, or reply here. <@${message.author.id}>`;
      const allowed = { parse: [], users: [message.author.id], roles: role && opts.pingRoles ? [role.id] : [] };
      let link;
      try {
        if (channel.type === FORUM) {
          const title = `🎮 ${game} · ${players ? `${players} more` : 'LFG'} · ${who}`.slice(0, 100);
          const post = await client.rest.post(`/channels/${channel.id}/threads`, { body: { name: title, message: { content: text, allowed_mentions: allowed } } });
          const threadId = post?.id;
          const firstId = post?.message?.id ?? post?.last_message_id ?? threadId;
          if (threadId && firstId) await client.rest.put(`/channels/${threadId}/messages/${firstId}/reactions/${encodeURIComponent(JOIN)}/@me`).catch(() => {});
          link = threadId ? `${ctx.appUrl}/channels/${guild.id}/${threadId}` : null;
        } else {
          const sent = await client.channels.send(channel.id, { content: text, allowed_mentions: allowed });
          await sent?.react?.(JOIN).catch(() => {});
          link = sent?.id ? ctx.messageUrl(guild.id, channel.id, sent.id) : null;
        }
      } catch (err) {
        return message.reply(`Couldn't post in <#${channel.id}>: ${err.message}`);
      }
      last.set(key, Date.now());
      ctx.stat?.('lfg');
      return message.reply(`🎮 Posted${role ? ` and pinged **${role.name}**` : ''}${link ? `: ${link}` : ''}`);
    },
  });
}
