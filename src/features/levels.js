// Leveling: XP for chatting, level-up messages, role rewards (e.g. Trusted at level 5), !rank and !leaderboard.
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { LevelStore, levelFromXp, progressBar, rewardsFor } from '../levels.js';

export function setupLevels(ctx) {
  const { client, config } = ctx;
  if (!config.leveling?.enabled) return;
  const store = new LevelStore(join(ctx.dataDir, 'levels.json'), config.leveling);
  ctx.levelLeaderboard = (guildId) => store.ranking(guildId).slice(0, 10).map((row) => ({ ...row, level: levelFromXp(row.xp).level }));
  setInterval(() => store.flush(), 30e3).unref();
  /** For !whois: { level, xp, rank } or null. */
  ctx.levelOf = (guildId, userId) => {
    const { xp } = store.get(guildId, userId);
    if (!xp) return null;
    return { xp, level: levelFromXp(xp).level, rank: store.ranking(guildId).findIndex((r) => r.userId === userId) + 1 || null };
  };
  process.on('exit', () => store.flush());

  async function giveRewards(guild, member, level) {
    const given = [];
    for (const reward of rewardsFor(level, config.leveling.rewards)) {
      const role = ctx.findRole(guild, reward.role);
      if (!role || member.roles.has(role.id)) continue;
      try {
        await member.roles.add(role.id);
        given.push(role);
      } catch (err) {
        console.warn(`[levels] couldn't give ${role.name}: ${err.message}`);
      }
    }
    return given;
  }

  client.on(Events.MessageCreate, async (message) => {
    if (!message.guildId || message.author.bot || ctx.isCommand(message.content)) return;
    if (!config.leveling?.enabled) return; // this server turned leveling off ("!set leveling off")
    try {
      const guild = message.guild ?? (await message.resolveGuild());
      if (ctx.inChannelList(guild.channels.get(message.channelId) ?? { id: message.channelId }, config.leveling.ignoreChannels, guild)) return;
      const member = message.member ?? (await guild.members.resolve(message.author.id));
      const muted = ctx.findRole(guild, config.roles.muted);
      if (muted && member.roles.has(muted.id)) return;

      const result = store.award(guild.id, member.id);
      if (!result?.leveledUp) return;
      const rewards = await giveRewards(guild, member, result.level);
      const where = (config.leveling.announceChannel && ctx.findChannel(guild, config.leveling.announceChannel)?.id) || message.channelId;
      const extra = rewards.length ? ` You unlocked ${rewards.map((r) => `**${r.name}**`).join(', ')}! 🎁` : '';
      await client.channels.send(where, `🎉 <@${member.id}> reached **level ${result.level}**!${extra}`);
      if (rewards.length) {
        await ctx.log(guild, config.channels.modLog, ctx.card({
          kind: 'create', title: '⬆️ Level reward given', author: member.user,
          summary: `<@${member.id}> reached level **${result.level}** and got ${rewards.map((r) => `<@&${r.id}>`).join(', ')}.`,
          footer: `User ID ${member.id}`,
        }));
      }
    } catch (err) {
      console.warn(`[levels] ${err.message}`);
    }
  });

  ctx.command({
    name: 'rank', category: 'Fun', usage: 'rank [@user]', description: 'your level and XP',
    run: async ({ message, guild, args }) => {
      const id = ctx.targetId(message, args[0]) ?? message.author.id;
      const { xp } = store.get(guild.id, id);
      const { level, current, needed } = levelFromXp(xp);
      const place = store.ranking(guild.id).findIndex((r) => r.userId === id) + 1;
      const user = await ctx.resolveUser(guild, id);
      const next = (config.leveling.rewards ?? []).filter((r) => r.level > level).sort((a, b) => a.level - b.level)[0];
      await message.reply({ embeds: [ctx.card({
        kind: 'info', title: `⭐ Level ${level}`, author: user,
        summary: `<@${id}>${place ? ` · rank **#${place}**` : ''}\n\n${progressBar(current, needed)} **${current} / ${needed} XP**`,
        details: next ? [`🎁 **${next.role}** unlocks at level ${next.level}.`] : [],
      })] });
    },
  });

  ctx.command({
    name: 'leaderboard', category: 'Fun', usage: 'leaderboard', description: 'top 10 most active members',
    run: async ({ message, guild }) => {
      const top = store.ranking(guild.id).slice(0, 10);
      if (!top.length) return message.reply('Nobody has any XP yet. Start chatting!');
      const medals = ['🥇', '🥈', '🥉'];
      const lines = top.map((r, i) => `${medals[i] ?? `\`#${i + 1}\``} <@${r.userId}> · level **${levelFromXp(r.xp).level}** · ${r.xp} XP`);
      await message.reply({ embeds: [ctx.card({ kind: 'info', title: `🏆 ${guild.name} leaderboard`, summary: lines.join('\n') })] });
    },
  });
}
