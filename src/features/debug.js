// !debug: owner-only testing tools. Read-only except `!debug log`, which posts one test card.
//   !debug                     this list
//   !debug info                ids, version, uptime, servers, owners
//   !debug config <path>       a setting's effective value here, e.g. !debug config logging.routes
//   !debug perms [#channel]    what the bot can do in a channel (its own calculation, like the self-check)
//   !debug channel <name|id>   how a channel name or ID resolves
//   !debug log <category>      post a test card where that log type goes (voice, emojis, server...)
//   !debug star <messageId> [#channel]  the real ⭐ count the starboard sees on a message
//   !debug modmail             modmail channel, setting and open threads for this server
import { PermissionFlags as P } from '@fluxerjs/core';
import { getPath } from '../settings.js';
import { channelPermissions } from '../perms.js';
import { LOG_FALLBACK } from '../auditlog.js';

const CHECK = ['ViewChannel', 'SendMessages', 'EmbedLinks', 'AttachFiles', 'ReadMessageHistory', 'AddReactions', 'ManageMessages', 'ManageChannels', 'CreatePublicThreads', 'SendMessagesInThreads', 'MentionEveryone'];
const LOG_CATEGORIES = ['bot', 'applications', 'channels', 'threads', 'webhooks', 'emojis', 'invites', 'messages', 'members', 'roles', 'server', 'moderation', 'voice'];

export function setupDebug(ctx) {
  const { client, config } = ctx;
  const code = (v) => `\`\`\`json\n${JSON.stringify(v, null, 2)?.slice(0, 1800) ?? 'undefined'}\n\`\`\``;
  const channelArg = (guild, arg) => {
    const id = /^<#(\d+)>$/.exec(arg ?? '')?.[1] ?? (/^\d{15,}$/.test(arg ?? '') ? arg : null);
    return id ? guild.channels.get(id) : arg ? ctx.findChannel(guild, String(arg).replace(/^#/, '')) : null;
  };

  const subs = {
    help: { usage: '', about: 'this list' },
    info: { usage: '', about: 'ids, version, uptime, servers, owners' },
    config: { usage: '<path>', about: "a setting's effective value in this server" },
    perms: { usage: '[#channel]', about: 'what the bot can do in a channel' },
    channel: { usage: '<name|id>', about: 'how a channel name or ID resolves' },
    log: { usage: '<category>', about: `post a test card where a log type goes (${LOG_CATEGORIES.join(', ')})` },
    star: { usage: '<messageId> [#channel]', about: 'the ⭐ count the starboard sees' },
    modmail: { usage: '', about: 'modmail channel, setting and open threads' },
  };

  ctx.command({
    name: 'debug', category: 'Setup', perm: 'owner', usage: 'debug <info|config|perms|channel|log|star|modmail>',
    description: 'owner testing tools (!debug for the list)',
    run: async ({ message, guild, args }) => {
      const sub = (args[0] ?? 'help').toLowerCase();
      const rest = args.slice(1);
      switch (sub) {
        case 'info': {
          const me = guild.members.me ?? (await guild.members.fetchMe?.().catch(() => null));
          return message.reply(code({
            bot: { id: client.user?.id, name: client.user?.username },
            server: { id: guild.id, name: guild.name, owner: guild.ownerId, members: guild.memberCount },
            you: { id: message.author.id, botOwner: ctx.isBotOwner(message.author) },
            botOwners: [...ctx.botOwnerIds()],
            servers: ctx.guildList().map((g) => `${g.name} (${g.id})`),
            botRoles: me ? [...me.roles.cache.values()].map((r) => r.name) : null,
            uptimeSeconds: Math.round(process.uptime()), node: process.version, pid: process.pid,
          }));
        }
        case 'config': {
          if (!rest[0]) return message.reply(`Usage: \`${config.prefix}debug config <path>\`, e.g. \`logging.routes\`, \`starboard\`, \`modmail.channel\`.`);
          const value = getPath(ctx.settings?.for(guild.id) ?? config, rest[0]);
          const override = ctx.settings?.overrides(guild.id)?.[rest[0]];
          return message.reply(`**${rest[0]}**${override !== undefined ? ' (set for this server)' : ' (default)'}\n${code(value)}`);
        }
        case 'perms': {
          const ch = rest[0] ? channelArg(guild, rest.join(' ')) : guild.channels.get(message.channelId);
          if (!ch) return message.reply(`No channel ${rest.join(' ')}.`);
          const me = guild.members.me ?? (await guild.members.fetchMe?.().catch(() => null));
          if (!me) return message.reply("I couldn't load my own member.");
          const bits = channelPermissions({
            guildId: guild.id, everyonePerms: guild.roles.get(guild.id)?.permissions, memberRoles: [...me.roles.cache.values()],
            memberId: me.id, overwrites: ch.permissionOverwrites?.cache ?? new Map(), adminBit: P.Administrator,
          });
          const has = (name) => (typeof P[name] === 'bigint' ? (BigInt(bits) & P[name]) === P[name] : null);
          return message.reply(`**Bot permissions in <#${ch.id}>**\n${CHECK.filter((n) => has(n) !== null).map((n) => `${has(n) ? '✅' : '❌'} ${n}`).join('\n')}`);
        }
        case 'channel': {
          const ch = channelArg(guild, rest.join(' '));
          if (!ch) return message.reply(`No channel matches **${rest.join(' ') || '?'}** (names are matched ignoring case).`);
          return message.reply(code({ id: ch.id, name: ch.name, type: ch.type, parent: ch.parentId ? guild.channels.get(ch.parentId)?.name ?? ch.parentId : null }));
        }
        case 'log': {
          const cat = (rest[0] ?? '').toLowerCase();
          if (!LOG_CATEGORIES.includes(cat)) return message.reply(`Pick one: ${LOG_CATEGORIES.join(', ')}.`);
          const fallback = config.logging?.channel ?? config.channels.modLog;
          const where = ctx.logRouted?.(guild, cat, fallback) ?? ctx.logTo(guild, cat, LOG_FALLBACK[cat] ? ctx.logTo(guild, LOG_FALLBACK[cat], fallback) : fallback);
          const sent = await ctx.log(guild, where, ctx.card({ kind: 'info', title: `🧪 Test: ${cat} log`, summary: `This is where **${cat}** logs go. Sent by <@${message.author.id}> with \`${config.prefix}debug log\`.` }));
          return message.reply(sent ? `🧪 Sent a test **${cat}** card to ${ctx.channelLabel(guild, where)}.` : `⚠️ Couldn't post in ${ctx.channelLabel(guild, where)}: missing channel or permission.`);
        }
        case 'star': {
          if (!/^\d{15,}$/.test(rest[0] ?? '')) return message.reply(`Usage: \`${config.prefix}debug star <messageId> [#channel]\` (right-click a message → Copy ID).`);
          const ch = rest[1] ? channelArg(guild, rest.slice(1).join(' ')) : guild.channels.get(message.channelId);
          const msg = ch && (await client.channels.fetchMessage(ch.id, rest[0]).catch(() => null));
          if (!msg) return message.reply('I couldn\'t fetch that message (wrong channel?).');
          const sb = config.starboard ?? {};
          const n = ctx.starCount?.(msg, sb.emoji) ?? 0;
          return message.reply(`${sb.emoji ?? '⭐'} **${n}** on that message · threshold **${sb.threshold}** · starboard ${sb.enabled ? 'on' : 'off'} → ${ctx.channelLabel(guild, sb.channel)} ${ctx.findChannel(guild, sb.channel ?? '') ? '✅' : '❌ (no such channel)'}`);
        }
        case 'modmail': {
          const mm = config.modmail ?? {};
          const ch = mm.channel && ctx.findChannel(guild, mm.channel);
          return message.reply(code({
            enabled: !!mm.enabled, channel: mm.channel, channelFound: !!ch, pingRole: mm.pingRole, pingRoleFound: !!ctx.findRole(guild, mm.pingRole ?? ''),
            openThreads: Object.values(ctx.supportThreads?.() ?? {}).filter((t) => t.guildId === guild.id).map((t) => ({ kind: t.kind, user: t.userId, thread: t.threadId })),
          }));
        }
        default:
          return message.reply(`**🧪 Debug (bot owners only)**\n${Object.entries(subs).map(([k, s]) => `\`${config.prefix}debug ${k}${s.usage ? ` ${s.usage}` : ''}\` ${s.about}`).join('\n')}`);
      }
    },
  });
}
