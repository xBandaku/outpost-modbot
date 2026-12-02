// Server logging: message edits/deletes, server changes from the live activity log, and voice activity.
import { Events, PermissionFlags } from '@fluxerjs/core';
import { describeAuditEntry, LOG_FALLBACK } from '../auditlog.js';
import { quote } from '../logstyle.js';

export function setupLogging(ctx) {
  const { client, config } = ctx;
  const opts = config.logging ?? {};
  if (!opts.enabled) return;
  const mainChannel = () => config.logging?.channel ?? config.channels.modLog; // per server

  // Chatty events (edits, deletes, voice) go to their own channel when it exists, so #logs stays readable.
  // Both helpers read config each time, so !reload applies changes immediately.
  const chatChannel = (guild) => {
    const name = config.logging?.messageChannel;
    return name && ctx.findChannel(guild, name) ? name : mainChannel();
  };
  /** A log category's channel (logging.routes), then its fallback category's, then `fallback`. */
  const routed = (guild, category, fallback) => ctx.logTo(guild, category, LOG_FALLBACK[category] ? ctx.logTo(guild, LOG_FALLBACK[category], fallback) : fallback);
  ctx.logRouted = routed;
  const ignored = (guild, channelId) => {
    const name = guild.channels.get(channelId)?.name?.toLowerCase();
    if (!name) return false;
    // The bot's own log channels are always skipped, whatever they're called: logging edits made in
    // "Moderation Logs" to "Message Logs" is just noise.
    const logChannels = [
      ...(config.logging?.ignoreChannels ?? []), ...Object.values(config.logging?.routes ?? {}),
      config.logging?.channel, config.logging?.messageChannel, config.channels?.modLog, config.channels?.automodLog,
    ];
    return logChannels.some((n) => typeof n === 'string' && n.toLowerCase() === name);
  };
  ctx.logIgnored = ignored;

  // ---------- messages ----------

  /** "📎 2 attachments: name.png, ..." for a deleted message, so staff know a file was removed too. */
  const attachmentNote = (message) => {
    const files = [...(message.attachments?.values?.() ?? [])];
    return files.length ? `📎 **${files.length} attachment${files.length === 1 ? '' : 's'}:** ${files.map((a) => a.name ?? 'file').join(', ').slice(0, 300)}` : null;
  };

  if (opts.messages) {
    client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
      if (newMessage.partial || newMessage.author?.bot || !newMessage.guildId) return;
      if (!oldMessage || oldMessage.content === newMessage.content) return; // unknown before-text, or only an embed loaded
      const guild = newMessage.guild ?? (await newMessage.resolveGuild().catch(() => null));
      if (!guild || ignored(guild, newMessage.channelId)) return;
      const logMsg = await ctx.log(guild, routed(guild, 'messages', chatChannel(guild)), ctx.card({
        kind: 'message', title: '✏️ Message edited', author: newMessage.author,
        summary: `<@${newMessage.author.id}> edited a message in <#${newMessage.channelId}>. ${ctx.jumpLink(guild.id, newMessage.channelId, newMessage.id)}`,
        details: [`**Before**\n${quote(oldMessage.content, 700)}`, `**After**\n${quote(newMessage.content, 700)}`],
        fields: [['Channel', `<#${newMessage.channelId}>`], ['Author', `<@${newMessage.author.id}>`]],
        footer: `User ID ${newMessage.author.id} · Message ID ${newMessage.id} · Channel ID ${newMessage.channelId}`,
      }));
      // Edits are common, so only the light-touch controls go on these cards.
      await ctx.attachActions?.(logMsg, { guildId: guild.id, targetId: newMessage.author.id, channelId: newMessage.channelId, messageId: newMessage.id }, ['🗑️', '⏱️']);
    });

    client.on(Events.MessageDelete, async (message) => {
      if (!message.guildId || ctx.botDeleted.has(message.id) || message.author?.bot) return;
      const guild = client.guilds.get(message.guildId);
      if (!guild || ignored(guild, message.channelId)) return;
      const who = message.author ? `<@${message.author.id}>` : 'Someone';
      await ctx.log(guild, routed(guild, 'messages', chatChannel(guild)), ctx.card({
        kind: 'delete', title: '🗑️ Message deleted', author: message.author,
        summary: `${who}'s message in <#${message.channelId}> was deleted.`,
        details: [message.content != null ? quote(message.content) : '> *Text unknown: it was sent before the bot last started.*', attachmentNote(message)].filter(Boolean),
        fields: [['Channel', `<#${message.channelId}>`], message.author ? ['Author', `<@${message.author.id}>`] : null],
        footer: `${message.author ? `User ID ${message.author.id} · ` : ''}Message ID ${message.id} · Channel ID ${message.channelId}`,
      }));
    });

    client.on(Events.MessageDeleteBulk, async ({ ids, channelId, guildId }) => {
      if (!guildId || ctx.purging === channelId) return; // !purge already logs itself
      const guild = client.guilds.get(guildId);
      if (guild && !ignored(guild, channelId)) {
        await ctx.log(guild, routed(guild, 'messages', chatChannel(guild)), ctx.card({
          kind: 'delete', title: '🗑️ Messages bulk-deleted', summary: `**${ids.length}** messages were deleted in <#${channelId}>.`,
          fields: [['Channel', `<#${channelId}>`], ['Messages', String(ids.length)]],
          footer: `Channel ID ${channelId}`,
        }));
      }
    });
  }

  // ---------- server changes (who changed what), straight from the activity log ----------

  if (opts.server) {
    client.on(Events.GuildAuditLogEntryCreate, async (entry) => {
      if (!entry.guildId || entry.userId === client.user.id) return; // the bot's own actions are logged as cases
      const d = describeAuditEntry(entry, PermissionFlags, { inviteBase: ctx.inviteBase });
      if (!d) return;
      const guild = client.guilds.get(entry.guildId);
      if (!guild) return;
      await ctx.log(guild, routed(guild, d.category, mainChannel()), ctx.card({
        kind: d.kind, title: d.title, author: await ctx.resolveUser(guild, d.actorId),
        summary: d.summary, details: d.details,
        footer: [d.actorId && `Actor ID ${d.actorId}`, d.targetId && `Target ID ${d.targetId}`].filter(Boolean).join(' · ') || undefined,
      }));
    });
  }

  // ---------- voice ----------

  if (opts.voice) {
    const where = new Map(); // "guildId:userId" -> channelId
    client.on(Events.VoiceStateUpdate, async (state) => {
      const guildId = state.guild_id;
      if (!guildId || state.member?.user?.bot) return;
      const key = `${guildId}:${state.user_id}`;
      const before = where.get(key) ?? null;
      const after = state.channel_id ?? null;
      if (before === after) return; // mute/deafen/stream toggles, not a move
      if (after) where.set(key, after); else where.delete(key);

      const guild = client.guilds.get(guildId);
      if (!guild) return;
      return ctx.withGuild(guild, async () => {
      const user = `<@${state.user_id}>`;
      const [title, summary, kind] =
        !before ? ['🔊 Joined voice', `${user} joined <#${after}>.`, 'info']
          : !after ? ['🔇 Left voice', `${user} left <#${before}>.`, 'message']
            : ['🔀 Switched voice channel', `${user} moved from <#${before}> to <#${after}>.`, 'info'];
      await ctx.log(guild, routed(guild, 'voice', chatChannel(guild)), ctx.card({ kind, title, summary, author: await ctx.resolveUser(guild, state.user_id) }));
      });
    });
  }
}
