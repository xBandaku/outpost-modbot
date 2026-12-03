// Server logging: message edits/deletes, server changes from the live activity log, and voice activity.
import { Events, PermissionFlags } from '@fluxerjs/core';
import { activityCard, describeAuditEntry, LOG_FALLBACK } from '../auditlog.js';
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
    const channel = guild.channels.get(channelId);
    if (!channel) return false;
    // The bot's own log channels are always skipped, whatever they're called: logging edits made in
    // "Moderation Logs" to "Message Logs" is just noise.
    const logChannels = [
      ...(config.logging?.ignoreChannels ?? []), ...Object.values(config.logging?.routes ?? {}),
      config.logging?.channel, config.logging?.messageChannel, config.channels?.modLog, config.channels?.automodLog,
    ];
    return logChannels.some((ref) => typeof ref === 'string' && ctx.isChannelRef(channel, ref, guild));
  };
  ctx.logIgnored = ignored;

  // ---------- messages ----------

  /** "📎 2 attachments: name.png, ..." for a deleted message, so staff know a file was removed too. */
  const attachmentNote = (message) => {
    const files = [...(message.attachments?.values?.() ?? [])];
    return files.length ? `📎 **${files.length} attachment${files.length === 1 ? '' : 's'}:** ${files.map((a) => a.name ?? 'file').join(', ').slice(0, 300)}` : null;
  };

  const messageMetadata = (message, link) => {
    const created = message.createdAt ?? message.timestamp;
    const seconds = created == null ? NaN : Math.floor(new Date(created).getTime() / 1000);
    return [
      `> **Channel:** <#${message.channelId}>`,
      `> **Message ID:** ${link ? `[${message.id}](${link})` : `\`${message.id}\``}`,
      `> **Message author:** ${message.author ? `<@${message.author.id}>` : 'Unknown'}`,
      Number.isFinite(seconds) && `> **Message created:** <t:${seconds}:R>`,
    ].filter(Boolean).join('\n');
  };

  if (opts.messages) {
    client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
      if (newMessage.partial || !newMessage.author || newMessage.author.id === client.user?.id || !newMessage.guildId) return;
      if (!oldMessage || oldMessage.content === newMessage.content) return; // unknown before-text, or only an embed loaded
      const guild = newMessage.guild ?? (await newMessage.resolveGuild().catch(() => null));
      if (!guild || ignored(guild, newMessage.channelId)) return;
      const link = ctx.messageUrl(guild.id, newMessage.channelId, newMessage.id);
      const card = ctx.card({
        kind: 'update', title: 'Message edited', summary: messageMetadata(newMessage, link),
      }).addFields(
        { name: 'Before', value: quote(oldMessage.content, 700).slice(0, 1000), inline: false },
        { name: 'After', value: quote(newMessage.content, 700).slice(0, 1000), inline: false },
      );
      const logMsg = await ctx.log(guild, routed(guild, 'messages', chatChannel(guild)), card);
      if (!newMessage.author.bot) {
        await ctx.attachActions?.(logMsg, { guildId: guild.id, targetId: newMessage.author.id, channelId: newMessage.channelId, messageId: newMessage.id }, ['🗑️', '⏱️']);
      }
    });

    client.on(Events.MessageDelete, async (message) => {
      if (!message.guildId || ctx.botDeleted.has(message.id) || message.author?.bot) return;
      const guild = client.guilds.get(message.guildId);
      if (!guild || ignored(guild, message.channelId)) return;
      await ctx.log(guild, routed(guild, 'messages', chatChannel(guild)), ctx.card({
        kind: 'delete', title: 'Message deleted', summary: messageMetadata(message),
        details: [attachmentNote(message)].filter(Boolean),
      }).addFields({
        name: 'Deleted content',
        value: message.content != null ? quote(message.content, 700).slice(0, 1000) : '*Original text unavailable.*',
        inline: false,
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
      const compact = activityCard(entry, d, guild, PermissionFlags);
      if (compact?.skip) return;
      const actor = await ctx.resolveUser(guild, d.actorId);
      let card;
      if (compact) {
        const target = ['members', 'moderation'].includes(d.category) ? await ctx.resolveUser(guild, d.targetId) : null;
        card = ctx.card({ ...compact, thumbnail: target?.displayAvatarURL?.({ size: 128 }) });
        const name = actor?.username ?? actor?.globalName ?? d.actorId;
        if (name) card.setFooter({ text: name, iconURL: actor?.displayAvatarURL?.({ size: 64 }) });
      } else card = ctx.card({
        kind: d.kind, title: d.title, author: actor,
        summary: d.summary, details: d.details,
        footer: [d.actorId && `Actor ID ${d.actorId}`, d.targetId && `Target ID ${d.targetId}`].filter(Boolean).join(' · ') || undefined,
      });
      await ctx.log(guild, routed(guild, d.category, mainChannel()), card);
    });
  }

  // ---------- voice ----------

  if (opts.voice) {
    const voiceByGuild = new Map();
    client.on(Events.VoiceStatesSync, ({ guildId, voiceStates } = {}) => {
      if (!guildId || !Array.isArray(voiceStates)) return;
      voiceByGuild.set(guildId, new Map(voiceStates.filter((state) => state.user_id && state.channel_id)
        .map((state) => [state.user_id, state.channel_id])));
    });
    client.on(Events.VoiceStateUpdate, async (state) => {
      const guildId = state.guild_id;
      if (!guildId || !state.user_id) return;
      if (!voiceByGuild.has(guildId)) voiceByGuild.set(guildId, new Map());
      const where = voiceByGuild.get(guildId);
      const before = where.get(state.user_id) ?? null;
      const after = state.channel_id ?? null;
      if (before === after) return; // mute/deafen/stream toggles, not a move
      if (after) where.set(state.user_id, after); else where.delete(state.user_id);
      if (state.member?.user?.bot) return;

      const guild = client.guilds.get(guildId);
      if (!guild) return;
      return ctx.withGuild(guild, async () => {
        const channelId = after ?? before;
        const channel = guild.channels.get(channelId);
        const count = [...where.values()].filter((id) => id === channelId).length;
        const limit = channel?.userLimit;
        const [title, kind] = !before ? ['User joined channel', 'create']
          : !after ? ['User left channel', 'delete'] : ['User moved channels', 'info'];
        const user = await ctx.resolveUser(guild, state.user_id);
        const summary = [
          `> **User:** <@${state.user_id}>`,
          before && after ? `> **Channel:** <#${before}> → <#${after}>` : `> **Channel:** <#${channelId}>`,
          `> **Users:** ${count}${channel ? `/${limit || '∞'}` : ''}`,
        ].join('\n');
        await ctx.log(guild, routed(guild, 'voice', chatChannel(guild)), ctx.card({
          kind, title, summary, thumbnail: user?.displayAvatarURL?.({ size: 128 }),
        }));
      });
    });
  }
}
