// Weekly digest: once a week (default Sunday 18:00) one card sums up the free games and feed posts of
// the past 7 days, with jump links to each original post, plus what Epic gives away next. Quieter than
// live alerts for people who mute #free-games. !digest previews it; !digest post sends it now.
import { join } from 'node:path';
import { PermissionFlags } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';

export const DIGEST_DEFAULTS = { enabled: true, weekday: 0, hour: 18, channel: null };
const WEEK = 7 * 864e5;

export function setupDigest(ctx, { now: clock = () => Date.now() } = {}) {
  const { client, config } = ctx;
  const store = new JsonFile(join(ctx.dataDir, 'digest.json'), { lastSent: {} });
  const opts = ctx.live(() => ({ ...DIGEST_DEFAULTS, ...(config.digest ?? {}) }));
  const ts = (ms, s = 'R') => `<t:${Math.floor(ms / 1000)}:${s}>`;

  /** The digest card for a server, or null when there was nothing this week. */
  function build(guild, now = clock()) {
    const since = now - WEEK;
    const games = (ctx.freeGames?.historySince(guild.id, since) ?? []).filter((h) => !h.upcoming);
    const posts = ctx.rss?.historySince(guild.id, since) ?? [];
    const next = ctx.freeGames?.latest?.upcoming ?? [];
    if (!games.length && !posts.length && !next.length) return null;
    const jump = (h) => (h.messageId ? ` · [post ↗](${ctx.messageUrl(guild.id, h.channelId, h.messageId)})` : '');
    const details = [];
    if (games.length) {
      details.push(`**🎮 Free games this week (${games.length})**\n${games.slice(-10).map((h) => `• [${h.title}](${h.url}) on ${h.store}${h.worth ? ` (~~${h.worth}~~)` : ''}${h.endsAt && h.endsAt > now ? `, until ${ts(h.endsAt)}` : h.endsAt ? ' (ended)' : ''}${jump(h)}`).join('\n')}`);
    }
    if (next.length) details.push(`**🔜 Next on Epic**\n${next.slice(0, 3).map((u) => `• [${u.title}](${u.url}) free ${ts(u.startsAt)}`).join('\n')}`);
    if (posts.length) {
      details.push(`**📰 From your feeds (${posts.length})**\n${posts.slice(-10).map((h) => `• ${h.feedName ? `${h.feedName}: ` : ''}${h.link ? `[${h.title}](${h.link})` : h.title}${jump(h)}`).join('\n')}${posts.length > 10 ? `\n…and ${posts.length - 10} more.` : ''}`);
    }
    return ctx.card({
      kind: 'info', title: `🗞️ Weekly digest for ${guild.name}`,
      summary: `The past 7 days in one place.`,
      details: details.map((d, i) => (i ? `\n${d}` : d)),
      footer: `${config.prefix}freegames for what's free right now`,
    });
  }

  const channelFor = (guild) => ctx.findChannel(guild, opts.channel || config.freeGames?.channel || 'free-games');

  async function sendFor(guild, now = clock()) {
    const card = build(guild, now);
    const channel = channelFor(guild);
    if (!card || !channel) return false;
    await client.channels.send(channel.id, { embeds: [card] });
    store.data.lastSent[guild.id] = now;
    store.save();
    return true;
  }

  /** Sends to every server whose digest time has come this week. */
  async function tick(now = clock()) {
    let sent = 0;
    for (const guild of ctx.guildList()) {
      await ctx.withGuild(guild, async () => {
        if (!opts.enabled) return;
        const d = new Date(now);
        if (d.getDay() !== Number(opts.weekday) || d.getHours() < Number(opts.hour)) return;
        if (now - (store.data.lastSent[guild.id] ?? 0) < 6 * 864e5) return; // already sent this week
        try { if (await sendFor(guild, now)) sent++; } catch (err) { console.warn(`[digest] ${guild.name}: ${err.message}`); }
      });
    }
    return sent;
  }

  ctx.digest = { build, tick, sendFor, store };
  client.on('ready', () => {
    setInterval(() => tick().catch((e) => console.warn(`[digest] ${e.message}`)), 15 * 60e3).unref?.();
  });

  ctx.command({
    name: 'digest', category: 'Setup', perm: PermissionFlags.ManageGuild, usage: 'digest [post]',
    description: 'preview the weekly digest here, or post it now',
    run: async ({ message, guild, args }) => {
      if (args[0]?.toLowerCase() === 'post') {
        const channel = channelFor(guild);
        if (!channel) return message.reply(`No digest channel. Set \`digest.channel\` or create ${ctx.channelLabel(guild, config.freeGames?.channel ?? 'free-games')}.`);
        return message.reply((await sendFor(guild)) ? `🗞️ Digest posted in <#${channel.id}>.` : 'Nothing happened this week, so there is no digest to post.');
      }
      const card = build(guild);
      if (!card) return message.reply('Nothing happened this week, so the digest would be empty (it is skipped then).');
      const day = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][opts.weekday] ?? '?';
      return message.reply({ content: `Preview. It posts every **${day} after ${opts.hour}:00** in ${channelFor(guild) ? `<#${channelFor(guild).id}>` : '(no channel)'}${opts.enabled ? '' : ' (currently off)'}.`, embeds: [card] });
    },
  });
}
