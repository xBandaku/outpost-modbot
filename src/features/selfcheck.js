// Startup self-check: can the bot actually post in every channel it's set up to use? Moving a channel
// into a category (which syncs its permissions) or editing @everyone can silently break a feature.
import { Events } from '@fluxerjs/core';
import { channelPermissions, missingPerms } from '../perms.js';

const BASIC = ['ViewChannel', 'SendMessages', 'EmbedLinks', 'ReadMessageHistory'];

/** Channel name → what the bot needs there, from config. */
export function requiredChannels(config) {
  const add = (map, name, extra = []) => { if (name) map.set(name, [...new Set([...(map.get(name) ?? BASIC), ...extra])]); };
  const need = new Map();
  add(need, config.channels?.modLog, ['AddReactions']);
  add(need, config.channels?.automodLog, ['AddReactions']);
  if (config.logging?.enabled) add(need, config.logging.messageChannel ?? config.channels?.modLog, ['AddReactions']);
  if (config.modmail?.enabled) add(need, config.modmail.channel, ['AttachFiles']);
  if (config.starboard?.enabled) add(need, config.starboard.channel);
  if (config.polls) add(need, config.polls.channel ?? 'polls', ['AddReactions', 'ManageMessages']);
  if (config.verification?.enabled) add(need, config.verification.channel ?? 'verify', ['AddReactions', 'ManageMessages']);
  if (config.tickets?.enabled) add(need, 'tickets', ['AddReactions', 'ManageMessages']);
  if (config.welcome?.enabled) add(need, config.welcome.channel, ['AttachFiles']);
  if (config.goodbye?.enabled) add(need, config.goodbye.channel);
  return need;
}

export function setupSelfCheck(ctx) {
  const { client, config, PermissionFlags: P } = ctx;

  async function check(guild) {
    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (!me) return [];
    const problems = [];
    for (const [name, needed] of requiredChannels(config)) {
      const ch = ctx.findChannel(guild, name);
      if (!ch) { problems.push(`${ctx.channelLabel(guild, name)}: channel not found`); continue; }
      // Not member.permissionsIn(): on Outpost it reported "can send" in channels where @everyone is denied
      // and the bot has no override (#polls refused the bot exactly that way). This calculation matched
      // what Outpost really enforced.
      const p = channelPermissions({
        guildId: guild.id, everyonePerms: guild.roles.get(guild.id)?.permissions,
        memberRoles: [...me.roles.cache.values()], memberId: me.id,
        overwrites: ch.permissionOverwrites?.cache ?? new Map(), adminBit: P.Administrator,
      });
      const missing = missingPerms(p, needed, P);
      if (missing.length) problems.push(`<#${ch.id}>: missing **${missing.join(', ')}**`);
    }
    return problems;
  }
  ctx.selfCheck = check;

  client.on(Events.Ready, async () => {
    await new Promise((r) => setTimeout(r, 5000)); // let servers finish loading
    for (const guild of ctx.guildList()) {
      await ctx.withGuild(guild, async () => {
        const problems = await check(guild).catch((e) => [`self-check failed: ${e.message}`]);
        if (!problems.length) { console.log('[selfcheck] all bot channels OK'); return; }
        console.warn(`[selfcheck] ${problems.length} problem(s): ${problems.join(' | ')}`);
        await ctx.log(guild, config.channels.automodLog, ctx.card({
          kind: 'danger', title: '⚠️ The bot is missing permissions',
          summary: 'Some features will fail until these are fixed. Give the **Bot** role these permissions in each channel (Channel settings → Permissions → Bot).',
          details: problems,
          footer: 'Checked at startup. Moving a channel into a category can reset its permissions.',
        }));
      });
    }
  });
}
