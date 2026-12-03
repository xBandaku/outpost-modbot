// !poll: reaction polls, posted in #polls (pinging the Polls role) with an optional end time.
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';
import { formatDuration } from '../automod.js';
import { parsePoll, formatResults } from '../poll.js';

const strip = (e) => (e ?? '').replace(/️/g, '');

export function setupPolls(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const cfg = ctx.live(() => ({ channel: 'polls', pingRole: 'Polls', singleChoice: true, ...(config.polls ?? {}) }));
  const store = new JsonFile(join(ctx.dataDir, 'polls.json'), { polls: {} });
  ctx.listPolls = (guildId) => Object.values(store.data.polls).filter((poll) => poll.guildId === guildId);
  const timers = new Map();

  const when = (t) => new Date(t).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const pollCard = (p, { ended = false, results = null } = {}) => ctx.card({
    kind: ended ? 'create' : 'info',
    title: `📊 ${p.question}`,
    summary: results
      ? `${results.lines.join('\n\n')}\n\n**${results.total}** vote${results.total === 1 ? '' : 's'} in total.`
      : p.options.map((o) => `${o.emoji}  ${o.label}`).join('\n'),
    details: ended ? ['🔒 **This poll has ended.**'] : [
      cfg.singleChoice ? '🗳️ React to vote. One vote each: picking another option moves your vote.' : '🗳️ React to vote. You can pick more than one.',
      p.endsAt ? `⏰ Ends ${when(p.endsAt)}` : `⏰ Open until staff end it (\`${config.prefix}endpoll\`)`,
    ],
    footer: `Poll by ${p.authorName}`,
  });

  async function countVotes(msg, p) {
    const counts = [];
    for (const o of p.options) {
      const voters = new Set();
      let after;
      do {
        const page = await msg.fetchReactionUsersPage(o.emoji, { limit: 100, after });
        for (const u of page.users ?? []) if (!u.bot) voters.add(u.id);
        after = page.hasMore ? page.nextAfter : null;
      } while (after);
      counts.push(voters.size);
    }
    return counts;
  }

  const closing = new Map();
  function endPoll(messageId) {
    if (!closing.has(messageId)) {
      const pending = finishPoll(messageId).finally(() => closing.delete(messageId));
      closing.set(messageId, pending);
    }
    return closing.get(messageId);
  }

  async function finishPoll(messageId) {
    const p = store.data.polls[messageId];
    if (!p || p.ended) return null;
    // Only a deleted message ends it silently; a passing API error throws before it is marked ended, and the timer retries.
    const msg = await client.channels.fetchMessage(p.channelId, messageId).catch((err) => {
      if (ctx.isGone(err)) return null;
      throw err;
    });
    const results = msg ? formatResults(p.options, await countVotes(msg, p)) : null;
    if (msg) await msg.edit({ embeds: [pollCard(p, { ended: true, results })] });
    clearTimeout(timers.get(messageId));
    timers.delete(messageId);
    p.ended = true;
    p.endedAt = Date.now();
    store.save();
    if (!msg) return null;
    await client.channels.send(p.channelId, `📊 The poll **${p.question}** has ended: ${ctx.jumpLink(p.guildId, p.channelId, messageId)}`).catch(() => {});
    return results;
  }

  function schedule(messageId) {
    const p = store.data.polls[messageId];
    if (!p?.endsAt || p.ended) return;
    clearTimeout(timers.get(messageId));
    const delay = Math.min(Math.max(p.endsAt - Date.now(), 0), 2 ** 31 - 1);
    const t = setTimeout(() => {
      if (Date.now() < p.endsAt) return schedule(messageId);
      const attempt = () => endPoll(messageId).catch((e) => {
        console.warn(`[poll] ${e.message} (trying again in a minute)`);
        const r = setTimeout(attempt, 60e3);
        r.unref?.();
        timers.set(messageId, r);
      });
      attempt();
    }, delay);
    t.unref?.();
    timers.set(messageId, t);
  }
  ctx.endPoll = endPoll;

  async function publishPoll({ guild, channelId, parsed, authorName, role, dashboard = false }) {
    const p = {
      question: parsed.question, options: parsed.options, guildId: guild.id, channelId, authorName,
      endsAt: parsed.ms ? Date.now() + parsed.ms : null, ended: false,
    };
    const sent = await client.channels.send(channelId, {
      content: role ? `<@&${role.id}>` : undefined, embeds: [pollCard(p)],
      ...(dashboard ? { allowedMentions: { parse: [] } } : {}),
    });
    try {
      for (const option of p.options) await sent.react(option.emoji).catch((error) => {
        if (dashboard) throw error;
      });
      store.data.polls[sent.id] = p;
      store.save();
    } catch (error) {
      if (dashboard) {
        delete store.data.polls[sent.id];
        await sent.delete?.().catch(() => {});
      }
      throw error;
    }
    schedule(sent.id);
    return sent;
  }
  ctx.publishDashboardPoll = (options) => publishPoll({ ...options, dashboard: true });

  ctx.command({
    name: 'poll', category: 'Fun', perm: P.ManageMessages, usage: 'poll [1h] Question? | option | option',
    description: 'start a poll in #polls (no options = yes/no, up to 10 options)',
    run: async ({ message, guild, moderator, args }) => {
      const parsed = parsePoll(args);
      if (parsed.error) return message.reply(`${parsed.error}\nUsage: \`${config.prefix}poll 1d Best snack? | Chips | Cookies | Fruit\` or \`${config.prefix}poll Pizza tonight?\``);
      const channel = ctx.findChannel(guild, cfg.channel) ?? { id: message.channelId };
      const role = cfg.pingRole ? ctx.findRole(guild, cfg.pingRole) : null;
      const sent = await publishPoll({ guild, channelId: channel.id, parsed, role, authorName: moderator.user?.globalName || moderator.user?.username || 'staff' });
      if (channel.id !== message.channelId) {
        await message.reply(`📊 Poll posted in <#${channel.id}>${parsed.ms ? `, ending in ${formatDuration(parsed.ms)}` : ''}. End it early with \`${config.prefix}endpoll ${sent.id}\`.`);
      } else {
        ctx.markBotDeleted(message.id);
        await message.delete().catch(() => {});
      }
    },
  });

  ctx.command({
    name: 'endpoll', category: 'Fun', perm: P.ManageMessages, usage: 'endpoll [messageID]', description: 'end a poll now and show the results (latest poll if no ID)',
    run: async ({ message, guild, args }) => {
      const open = Object.entries(store.data.polls).filter(([, p]) => p.guildId === guild.id && !p.ended);
      const id = args[0] ?? open.at(-1)?.[0];
      if (!id || !store.data.polls[id] || store.data.polls[id].ended || store.data.polls[id].guildId !== guild.id) return message.reply('No running poll with that message ID.');
      const results = await endPoll(id);
      await message.reply(results ? `📊 Poll ended with ${results.total} vote(s).` : 'Ended it, but the poll message is gone, so there are no results to show.');
    },
  });

  // Single choice: a new vote removes the same person's other votes on that poll.
  client.on(Events.MessageReactionAdd, async (r) => {
    if (!cfg.singleChoice || r.userId === client.user.id) return;
    const p = store.data.polls[r.messageId];
    if (!p || p.ended) return;
    const chosen = p.options.find((o) => strip(o.emoji) === strip(r.emoji?.name));
    const msg = await client.channels.fetchMessage(r.channelId, r.messageId).catch(() => null);
    if (!msg) return;
    if (!chosen) return msg.removeReaction?.(r.emoji?.name, r.userId).catch(() => {}); // not an option
    for (const o of p.options) {
      if (o !== chosen) await msg.removeReaction?.(o.emoji, r.userId).catch(() => {});
    }
  });

  client.on(Events.Ready, () => {
    // Forget polls that ended over 30 days ago, so polls.json doesn't grow forever.
    const cutoff = Date.now() - 30 * 864e5;
    let pruned = 0;
    for (const [id, p] of Object.entries(store.data.polls)) {
      if (p.ended && (p.endedAt ?? p.endsAt ?? Date.now()) < cutoff) { delete store.data.polls[id]; pruned++; }
    }
    if (pruned) store.save();
    for (const id of Object.keys(store.data.polls)) schedule(id);
  });
}
