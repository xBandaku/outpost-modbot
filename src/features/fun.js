// Fun extras: starboard, giveaways, !serverinfo and !userinfo.
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';
import { GiveawayStore, pickWinners } from '../giveaway.js';
import { parseDuration, formatRemaining } from '../automod.js';
import { accountAgeDays, formatAge } from '../raid.js';

export function setupFun(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const FUN = 'Fun';
  const dateOnly = (d) => (d ? new Date(d).toISOString().slice(0, 10) : 'unknown');

  // ---------- info commands ----------

  ctx.command({
    name: 'serverinfo', category: FUN, usage: 'serverinfo', description: 'facts about this server',
    run: async ({ message, guild }) => {
      const channels = [...guild.channels.values()];
      const emojis = [...guild.emojis.values()];
      await message.reply({ embeds: [ctx.embed('fun', `🐼 ${guild.name}`, [
        ['Owner', `<@${guild.ownerId}>`],
        ['Members', guild.memberCount ?? '?'],
        ['Created', dateOnly(guild.createdAt)],
        ['Channels', `${channels.filter((c) => c.type !== 4).length} (${channels.filter((c) => c.type === 4).length} categories)`],
        ['Roles', guild.roles.size - 1],
        ['Emojis', `${emojis.length} (${emojis.filter((e) => e.animated).length} animated)`],
      ])] });
    },
  });

  ctx.command({
    name: 'userinfo', category: FUN, usage: 'userinfo [@user]', description: 'facts about a member',
    run: async ({ message, guild, moderator, args }) => {
      const id = ctx.targetId(message, args[0]) ?? message.author.id;
      const member = await guild.members.resolve(id).catch(() => null);
      if (!member) return message.reply("That user isn't in this server.");
      const roles = [...member.roles.cache.values()].filter((r) => r.name !== '@everyone').sort((a, b) => b.position - a.position);
      const fields = [
        ['Member', `<@${member.id}> ${member.user.username}`],
        ['Account age', formatAge(accountAgeDays(member.id))],
        ['Joined', dateOnly(member.joinedAt)],
        ['Roles', roles.length ? roles.map((r) => `<@&${r.id}>`).join(' ') : 'none'],
      ];
      // Staff also see the member's moderation record.
      if (moderator.permissions.has(P.ModerateMembers) && ctx.cases) {
        fields.push(['Cases', `${ctx.cases.forUser(guild.id, member.id).length} (see \`${config.prefix}history\`)`]);
        fields.push(['Warnings', ctx.warnings.active(guild.id, member.id).length]);
      }
      await message.reply({ embeds: [ctx.embed('fun', `👤 ${member.displayName ?? member.user.username}`, fields)] });
    },
  });

  // ---------- starboard ----------

  // "⭐" and "⭐️" (with the emoji variation selector) are the same star.
  const sameEmoji = (a, b) => String(a ?? '').replace(/️/g, '') === String(b ?? '').replace(/️/g, '');
  /** How many of `emoji` a message has, from its reactions (0 if none). */
  const starCount = (msg, emoji) => {
    for (const r of msg?.reactions?.cache?.values?.() ?? msg?.reactions ?? []) {
      if (sameEmoji(r.emoji?.name, emoji)) return Number(r.count) || 0;
    }
    return 0;
  };
  ctx.starCount = starCount;
  const star = ctx.live(() => config.starboard ?? {});
  if (star?.enabled) {
    const posted = new JsonFile(join(ctx.dataDir, 'starboard.json'), {}); // original message id -> starboard message id
    const starLocks = new Map(); // message id -> tail of its queue

    client.on(Events.MessageReactionAdd, async (p) => {
      // star.enabled is read per server here: `!set starboardon off` in one server must stop it there.
      if (!star.enabled || !sameEmoji(p.emoji?.name, star.emoji) || !p.reaction?.guildId) return;
      const guild = client.guilds.get(p.reaction.guildId);
      const board = guild && ctx.findChannel(guild, star.channel);
      if (!board || p.channelId === board.id) return;
      // One star at a time per message: two quick stars used to both see "not posted yet" and post twice.
      const prev = starLocks.get(p.messageId) ?? Promise.resolve();
      const run = prev.then(() => starOne(p, guild, board));
      const tail = run.catch(() => {});
      starLocks.set(p.messageId, tail);
      tail.then(() => { if (starLocks.get(p.messageId) === tail) starLocks.delete(p.messageId); });
      await run;
    });

    async function starOne(p, guild, board) {
      try {
        // The reaction event always says count 1 (it's one person's reaction, not the total), so the
        // starboard never reached its threshold. Read the real total from a fresh copy of the message.
        const msg = await client.channels.fetchMessage(p.channelId, p.messageId).catch(() => null) ?? p.message ?? (await p.reaction.fetchMessage());
        const count = starCount(msg, star.emoji);
        if (msg.author.bot || count < star.threshold) return;
        const header = `${star.emoji} **${count}** · <#${msg.channelId}>`;
        ctx.onStar?.({ guildId: guild.id, authorId: msg.author.id, messageId: msg.id, count }); // for !stars
        const existing = posted.data[msg.id];
        if (existing) {
          const old = await client.channels.fetchMessage(board.id, existing).catch(() => null);
          if (old) await old.edit({ content: header });
          return;
        }
        const embed = ctx.card({
          kind: 'update', title: `⭐ From #${guild.channels.get(msg.channelId)?.name ?? 'a channel'}`, author: msg.author,
          summary: `${msg.content?.slice(0, 3800) || '*(no text)*'}\n\n${ctx.jumpLink(guild.id, msg.channelId, msg.id)}`,
          footer: `Message ID ${msg.id}`,
        });
        const image = [...(msg.attachments?.values?.() ?? [])].find((a) => /image/.test(a.contentType ?? a.content_type ?? ''));
        if (image) embed.setImage(image.url);
        const sent = await client.channels.send(board.id, { content: header, embeds: [embed] });
        posted.data[msg.id] = sent.id;
        posted.save();
      } catch (err) {
        console.warn(`[starboard] ${err.message}`);
      }
    }
  }

  // ---------- giveaways ----------

  const giveaways = new GiveawayStore(join(ctx.dataDir, 'giveaways.json'));
  ctx.listGiveaways = (guildId) => giveaways.file.data.giveaways.filter((giveaway) => giveaway.guildId === guildId);
  const GIFT = '🎉';
  const timers = new Map();

  function giveawayEmbed(g, { ended = false, winners = [] } = {}) {
    const lines = ended
      ? [`**Winner${winners.length === 1 ? '' : 's'}:** ${winners.length ? winners.map((u) => `<@${u.id}>`).join(', ') : 'nobody entered 😢'}`]
      : [`React with ${GIFT} to enter!`, `**Winners:** ${g.winnerCount}`, `**Ends:** in ${formatRemaining(Math.max(g.endAt - Date.now(), 1000))}`];
    return ctx.embed(ended ? 'info' : 'fun', `${GIFT} ${g.prize}`, []).setDescription(`${lines.join('\n')}\nHosted by <@${g.hostId}>`);
  }

  const finishing = new Map();
  function finish(g, options) {
    if (!finishing.has(g.messageId)) {
      const pending = draw(g, options).catch((err) => {
        if (g.pendingAnnouncement || (!g.ended && Date.now() >= g.endAt)) {
          schedule(g, 60e3);
        }
        throw err;
      }).finally(() => {
        finishing.delete(g.messageId);
        if (g.ended && !g.pendingAnnouncement) {
          clearTimeout(timers.get(g.messageId));
          timers.delete(g.messageId);
        }
      });
      finishing.set(g.messageId, pending);
    }
    return finishing.get(g.messageId);
  }

  async function draw(g, { reroll = false } = {}) {
    if (g.pendingAnnouncement) return announce(g);
    if (g.ended && !reroll) return;
    // Only a deleted message ends it with no result; a passing API error throws, and the timer retries.
    const msg = await client.channels.fetchMessage(g.channelId, g.messageId).catch((err) => {
      if (ctx.isGone(err)) return null;
      throw err;
    });
    if (!msg) {
      // The giveaway message was deleted: stop it, or it is retried after every restart forever.
      if (!g.ended) giveaways.markEnded(g.messageId, []);
      return null;
    }
    const users = [];
    let after;
    do {
      const page = await msg.fetchReactionUsersPage(GIFT, { limit: 100, after });
      users.push(...page.users);
      after = page.hasMore ? page.nextAfter : null;
    } while (after);
    // A reroll picks someone new: everyone who already won this giveaway is left out.
    const already = new Set(reroll ? [...(g.pastWinnerIds ?? []), ...(g.winnerIds ?? [])] : []);
    const winners = pickWinners(users.filter((u) => !already.has(u.id)), g.winnerCount);
    if (reroll && !winners.length) return [];
    if (reroll) g.pastWinnerIds = [...already];
    const text = winners.length
      ? `${GIFT} ${reroll ? 'New winner' : 'Congratulations'} ${winners.map((u) => `<@${u.id}>`).join(', ')}! You won **${g.prize}**!`
      : `${GIFT} Nobody entered the **${g.prize}** giveaway.`;
    g.pendingAnnouncement = text;
    giveaways.markEnded(g.messageId, winners.map((u) => u.id));
    await msg.edit({ embeds: [giveawayEmbed(g, { ended: true, winners })] }).catch(() => {});
    await announce(g);
    return winners;
  }

  async function announce(g) {
    await client.channels.send(g.channelId, g.pendingAnnouncement);
    delete g.pendingAnnouncement;
    giveaways.file.save();
  }

  /** The giveaway, if it belongs to this server (older ones are matched by channel). */
  const here = (g, guild) => (g && (g.guildId ? g.guildId === guild.id : !!guild.channels.get(g.channelId)) ? g : null);

  function schedule(g, delay = Math.min(Math.max(g.endAt - Date.now(), 0), 2 ** 31 - 1)) {
    clearTimeout(timers.get(g.messageId));
    timers.set(g.messageId, setTimeout(() => {
      if (!g.ended && Date.now() < g.endAt) return schedule(g);
      finish(g).catch((err) => console.warn(`[giveaway] ${err.message}`));
    }, delay));
    timers.get(g.messageId).unref?.();
  }

  ctx.command({
    name: 'giveaway', category: FUN, perm: P.ManageMessages, usage: 'giveaway 1h 1 Prize name', description: 'start a giveaway here (duration, winners, prize)',
    run: async ({ message, args }) => {
      const ms = parseDuration(args[0]);
      const winnerCount = Number(args[1]);
      const prize = args.slice(2).join(' ');
      if (!ms || !Number.isInteger(winnerCount) || winnerCount < 1 || winnerCount > 20 || !prize) {
        return message.reply(`Usage: \`${config.prefix}giveaway 1h 1 Steam key\` (duration, number of winners 1-20, prize)`);
      }
      const g = { guildId: message.guildId, channelId: message.channelId, hostId: message.author.id, prize, winnerCount, endAt: Date.now() + ms, ended: false };
      const sent = await client.channels.send(message.channelId, { embeds: [giveawayEmbed(g)] });
      await sent.react(GIFT).catch(() => {});
      g.messageId = sent.id;
      giveaways.add(g);
      schedule(g);
      ctx.markBotDeleted(message.id);
      await message.delete().catch(() => {});
    },
  });

  ctx.command({
    name: 'gend', category: FUN, perm: P.ManageMessages, usage: 'gend messageID', description: 'end a giveaway now',
    run: async ({ message, guild, args }) => {
      const g = here(giveaways.get(args[0]), guild);
      if (!g || g.ended) return message.reply('No running giveaway with that message ID.');
      await finish(g);
    },
  });

  ctx.command({
    name: 'greroll', category: FUN, perm: P.ManageMessages, usage: 'greroll messageID', description: 'pick new winners for an ended giveaway',
    run: async ({ message, guild, args }) => {
      const g = here(giveaways.get(args[0]), guild);
      if (!g || !g.ended) return message.reply('No ended giveaway with that message ID.');
      if (g.pendingAnnouncement) return message.reply('The previous result is still being announced. Try again shortly.');
      const winners = await finish(g, { reroll: true });
      if (winners?.length === 0) await message.reply('There are no eligible replacement winners.');
    },
  });

  client.on(Events.Ready, () => giveaways.file.data.giveaways.forEach((g) => {
    if (g.pendingAnnouncement) schedule(g, 0);
    else if (!g.ended) schedule(g);
  }));
}
