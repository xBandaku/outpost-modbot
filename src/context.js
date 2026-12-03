// Shared helpers every feature uses: lookups, logging, permission checks, and the command registry.
import { EmbedBuilder, PermissionFlags, ChannelType } from '@fluxerjs/core';

/** Channel types that can't hold messages (voice, stage, category); names are never resolved to these. */
export const NOT_POSTABLE = new Set([ChannelType.GuildVoice, ChannelType.GuildCategory, 13 /* stage */]);
import { parseInvocation } from './commands.js';
import { KIND_COLORS } from './logstyle.js';

/**
 * Compare channel names ignoring decoration: leading emoji/symbols, case, and spaces, hyphens or
 * underscores. So "automod-log" matches "🚨 Automod Log". IDs are left alone.
 */
export function normalizeChannelName(value) {
  const s = String(value ?? '').normalize('NFKC').trim().replace(/^<#(\d+)>$/, '$1').replace(/^#/, '');
  if (!s || /^\d+$/.test(s)) return s;
  return s
    .replace(/^(?:[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Emoji_Modifier}\p{Emoji_Modifier_Base}\p{So}\p{Sk}\p{P}\p{S}\p{Z}]|\uFE0F|\u200D|\u20E3)+/u, '')
    .replace(/[\s\-_]+/g, '')
    .toLowerCase();
}

const COLORS = {
  warn: 0xf1c40f, timeout: 0xe67e22, kick: 0xe74c3c, ban: 0x992d22, info: 0x3498db,
  automod: 0x9b59b6, server: 0x607d8b, message: 0x95a5a6, voice: 0x1abc9c, good: 0x2ecc71, fun: 0xe91e63,
};
// Long text goes full-width; short facts sit side by side.
const WIDE_FIELDS = new Set(['Reason', 'Message', 'Before', 'After', 'Changes', 'Detail', 'Roles', 'Prize', 'Winners']);

export function createContext({ client, config, dataDir, appUrl = 'https://outpost.unknowngamer.dev' }) {
  const commands = new Map();

  const ctx = {
    client,
    config,
    dataDir,
    commands,
    PermissionFlags,
    appUrl,
    inviteBase: `${appUrl}/invite`,

    /** Link that opens Outpost straight at a message. */
    messageUrl: (guildId, channelId, messageId) => `${appUrl}/channels/${guildId}/${channelId}/${messageId}`,
    jumpLink(guildId, channelId, messageId) {
      return `[Jump to message ↗](${ctx.messageUrl(guildId, channelId, messageId)})`;
    },

    /**
     * A fixed list of servers to loop over. Looping the live cache while awaiting is unsafe: when a server
     * finishes loading, its cache entry is replaced, and a Map revisits re-added keys, so it'd be seen twice.
     */
    guildList: () => [...new Map([...client.guilds.values()].map((g) => [g.id, g])).values()],

    /** The server a channel (or thread) belongs to, from the cache. */
    guildOfChannel(channelId) {
      const ch = client.channels?.get?.(channelId);
      const gid = ch?.guildId ?? ch?.guild?.id;
      return (gid && client.guilds?.get?.(gid)) || ctx.guildList().find((g) => g.channels?.get?.(channelId)) || null;
    },

    /** Things to save before the process exits (health.js runs them on SIGTERM/SIGINT). */
    shutdownHooks: [],
    onShutdown(fn) { ctx.shutdownHooks.push(fn); },

    findRole: (guild, name) => guild.roles.find((r) => r.name.toLowerCase() === name.toLowerCase()),
    /**
     * A channel the bot can post in, by ID, <#id>, or name. Voice, stage and category channels are
     * skipped: a voice channel called "General" used to win over a missing #general, so posts meant
     * for #general went to a voice channel and failed.
     *
     * IDs are tried first (they survive renames; settings store IDs now). Then an exact name,
     * ignoring case. Then a decorated name: leading emoji/symbols and spaces, hyphens or
     * underscores are ignored, so "automod-log" matches "🚨 Automod Log". Older name-based
     * settings keep working; do not hard-code a server's channel IDs here.
     */
    findChannel: (guild, ref) => {
      const raw = String(ref ?? '').trim().replace(/^<#(\d+)>$/, '$1');
      const wanted = raw.toLowerCase();
      if (!wanted) return undefined;
      if (/^\d+$/.test(wanted)) {
        const byId = guild.channels.get?.(wanted);
        if (byId) return NOT_POSTABLE.has(byId.type) ? undefined : byId;
      }
      const exact = guild.channels.find((c) => c.name?.toLowerCase() === wanted && !NOT_POSTABLE.has(c.type));
      if (exact) return exact;
      const key = normalizeChannelName(raw);
      if (!key || /^\d+$/.test(key)) return undefined;
      return guild.channels.find((c) => normalizeChannelName(c.name) === key && !NOT_POSTABLE.has(c.type));
    },
    /** Does a stored channel setting (an ID, or a name, including a decorated name) point at this channel? */
    isChannelRef(channel, ref, guild = channel?.guild) {
      if (!channel || ref === undefined || ref === null || ref === '') return false;
      const r = String(ref).trim().replace(/^<#(\d+)>$/, '$1').toLowerCase();
      if (/^\d+$/.test(r)) return r === String(channel.id);
      if (guild?.channels) return ctx.findChannel(guild, ref)?.id === channel.id;
      if (r === String(channel.id) || r === String(channel.name ?? '').toLowerCase()) return true;
      const key = normalizeChannelName(ref);
      return !!key && !/^\d+$/.test(key) && key === normalizeChannelName(channel.name);
    },
    /** Is this channel in a list of stored channel settings? */
    inChannelList(channel, list, guild) {
      return (list ?? []).some((ref) => ctx.isChannelRef(channel, ref, guild));
    },
    /** How to show a stored channel setting (an ID or a name) in a message: a clickable mention if it resolves. */
    channelLabel(guild, ref) {
      const ch = guild && ctx.findChannel(guild, ref);
      const text = String(ref ?? '').replace(/^#/, '');
      return ch || /^\d{5,}$/.test(text) ? `<#${ch?.id ?? text}>` : `#${text}`;
    },

    highestPosition(member) {
      return Math.max(0, ...[...member.roles.cache.values()].map((r) => r.position));
    },

    /**
     * Bot owners (BOT_OWNER_IDS in .env, comma-separated, plus config.botOwners) rank above every
     * permission: they can run any command on any server, including owner-only ones, and automod skips them.
     */
    botOwnerIds() {
      const fromEnv = (process.env.BOT_OWNER_IDS ?? '').split(/[\s,]+/);
      return new Set([...fromEnv, ...(config.botOwners ?? [])].map(String).filter((id) => /^\d{5,}$/.test(id)));
    },
    isBotOwner(userOrMember) {
      const id = userOrMember?.id ?? userOrMember?.user?.id ?? userOrMember;
      return !!id && ctx.botOwnerIds().has(String(id));
    },
    /** Has this Outpost permission, or is a bot owner (who has them all). */
    hasPerm(member, bit) {
      if (!member) return false;
      if (ctx.isBotOwner(member)) return true;
      return !!member.permissions?.has?.(bit);
    },
    /** May this member run this command? perm 'owner' = bot owners only. */
    canUse(member, command) {
      if (!command?.perm) return true;
      if (ctx.isBotOwner(member)) return true;
      // No bot owners set (e.g. a fresh install): owner-only commands fall back to the server owner, so they're never locked away.
      if (command.perm === 'owner') return ctx.botOwnerIds().size === 0 && !!member?.guild && member.guild.ownerId === member.id;
      return !!member?.permissions?.has?.(command.perm);
    },

    isExempt(member) {
      if (!member) return false;
      if (ctx.isBotOwner(member)) return true;
      if (member.guild.ownerId === member.id) return true;
      if (member.permissions.has(PermissionFlags.Administrator)) return true;
      const exempt = config.roles.exempt.map((n) => n.toLowerCase());
      return [...member.roles.cache.values()].some((r) => exempt.includes(r.name.toLowerCase()));
    },

    embed(type, title, fields = []) {
      return new EmbedBuilder()
        .setTitle(title)
        .setColor(COLORS[type] ?? COLORS.info)
        .addFields(
          ...fields.filter(Boolean).map(([name, value]) => ({
            name,
            value: String(value ?? '(none)').slice(0, 1000) || '(empty)',
            inline: !WIDE_FIELDS.has(name),
          })),
        );
    },

    /** Finds a user for a log card's author line (cache first, then the API). */
    async resolveUser(guild, id) {
      if (!id) return null;
      const cached = guild.members.get(id)?.user;
      if (cached) return cached;
      try {
        return (await client.users?.resolve?.(id)) ?? null;
      } catch {
        return null;
      }
    },

    /**
     * A tidy log card: avatar + name on top, a one-line summary, optional detail lines, IDs in the footer.
     * kind: create | update | delete | info | mod | danger | automod | message
     */
    card({ kind = 'info', title, author, summary, details = [], fields = [], footer, thumbnail }) {
      const e = new EmbedBuilder().setTitle(title).setColor(KIND_COLORS[kind] ?? KIND_COLORS.info);
      if (author && (author.globalName || author.username)) {
        e.setAuthor({ name: author.globalName || author.username, iconURL: author.displayAvatarURL?.({ size: 64 }) ?? undefined });
      }
      const body = [summary, details.length ? details.join('\n') : null].filter(Boolean).join('\n\n');
      if (body) e.setDescription(body.slice(0, 4000));
      const short = fields.filter(Boolean).filter(([, v]) => v !== undefined && v !== null && v !== '');
      if (short.length) e.addFields(...short.map(([name, value]) => ({ name, value: String(value).slice(0, 1000), inline: true })));
      if (footer) e.setFooter({ text: footer });
      if (thumbnail) e.setThumbnail(thumbnail);
      return e;
    },

    /** Posts an embed to a channel by name. `content` can carry a role ping. */
    /**
     * Which channel a kind of log goes to: logging.routes.<category> when that channel exists in this
     * server, else `fallback`. Categories: applications, channels, emojis, invites, members, messages,
     * moderation, roles, server, voice, webhooks, threads. See LOG_CATEGORIES in auditlog.js.
     */
    logTo(guild, category, fallback) {
      const name = config.logging?.routes?.[category];
      return name && ctx.findChannel(guild, name) ? name : fallback;
    },

    async log(guild, channelName, embed, content) {
      const channel = ctx.findChannel(guild, channelName);
      if (!channel) return console.warn(`[log] channel ${channelName} not found in ${guild.name}`);
      try {
        return await client.channels.send(channel.id, { content, embeds: [embed.setTimestamp(new Date())] });
      } catch (err) {
        console.warn(`[log] could not post in #${channel.name} (${channel.id}): ${err.message}`);
        return null;
      }
    },

    /**
     * Closes a ticket/modmail/appeal thread. Outpost refuses any change to a thread once it's locked
     * (unless you moderate threads, which a bot can't), so never lock first: lock + archive together,
     * or just archive if that's refused. Returns 'locked+archived', 'archived' or null.
     */
    async closeThreadChannel(thread) {
      if (!thread) return null;
      try { await thread.edit({ archived: true, locked: true }); return 'locked+archived'; } catch { /* try archive alone */ }
      try { await thread.setArchived(true); return 'archived'; } catch { return null; }
    },

    /**
     * A settings object that is worked out again on every read, so per-server settings apply.
     * Use instead of copying a section of config once at startup: ctx.live(() => ({ ...defaults, ...config.x })).
     */
    /** Runs fn with a server's settings in effect (index.js replaces this with the real one). */
    withGuild: (_guild, fn) => fn(),

    live(build) {
      return new Proxy({}, {
        get: (_t, key) => build()?.[key],
        has: (_t, key) => key in (build() ?? {}),
      });
    },

    /**
     * True when an API error means the channel or message really is gone (404 / not found), as opposed to
     * a passing failure (5xx, timeout) that is worth retrying.
     */
    isGone(err) {
      return err?.statusCode === 404 || err?.status === 404
        || ['CHANNEL_NOT_FOUND', 'MESSAGE_NOT_FOUND', 'UNKNOWN_CHANNEL', 'UNKNOWN_MESSAGE'].includes(err?.code)
        || /unknown (channel|message)/i.test(err?.message ?? '');
    },

    /** Deletes one of the bot's own messages after `seconds` (0 or less keeps it). */
    autoDelete(msg, seconds) {
      if (!msg?.delete || !(seconds > 0)) return;
      // Node timers overflow past ~24.8 days and fire after 1 ms; a delay that long means "keep it".
      const ms = seconds * 1e3;
      if (ms > 2 ** 31 - 1) return;
      setTimeout(() => {
        ctx.markBotDeleted(msg.id);
        msg.delete().catch(() => {});
      }, ms).unref?.();
    },

    /**
     * User ID from the argument itself (an @mention or a raw ID). Only when no argument was typed does it
     * fall back to the message's first mention, so `!ban 123… spam @Bob` targets 123…, not Bob.
     */
    targetId(message, arg) {
      if (arg) {
        const id = /^<@!?(\d+)>$/.exec(arg)?.[1] ?? arg;
        return /^\d{5,}$/.test(id) ? id : null;
      }
      return message.mentions?.[0]?.id ?? null;
    },

    /** Checks the moderator outranks the target and the bot can act on them. Returns an error string or null. */
    async canAct(guild, moderator, target, capability) {
      if (target.id === moderator.id) return "You can't do that to yourself.";
      if (target.id === guild.ownerId) return "You can't do that to the server owner.";
      if (moderator.id !== guild.ownerId && !ctx.isBotOwner(moderator) && ctx.highestPosition(target) >= ctx.highestPosition(moderator)) {
        return `${target.user.username}'s highest role is the same as or above yours.`;
      }
      if (!guild.members.me) await guild.members.fetchMe();
      // 'roleManageable' (mute/unmute is a role change): the bot needs Manage Roles and a higher role, not Moderate Members.
      const me = guild.members.me;
      const able = capability === 'roleManageable'
        ? Boolean(me?.permissions?.has?.(PermissionFlags.ManageRoles)) && ctx.highestPosition(target) < ctx.highestPosition(me)
        : target[capability];
      if (!able) return `My role is too low (or missing a permission) to do that to ${target.user.username}. Move the bot's role higher in Roles.`;
      return null;
    },

    /**
     * Registers a command. Fields: name, run, usage, description, category,
     * perm (PermissionFlags bit or null), needsMember (resolve first argument to a member).
     */
    command(def) {
      commands.set(def.name, { category: 'General', needsMember: false, perm: null, ...def });
    },

    /** Reads "!name args" (or "/name args" for a real bot command) out of a message, or null. */
    parseCommand(content) {
      return parseInvocation(content, { prefix: config.prefix, slash: config.slashCommands !== false, has: (n) => commands.has(n) });
    },
    /** True if the message is meant for the bot (so XP, ticket relays, appeals... skip it). */
    isCommand(content) {
      return (content ?? '').startsWith(config.prefix) || !!ctx.parseCommand(content);
    },

    // Messages the bot deletes itself (automod, purge), so the message logger doesn't log them twice.
    botDeleted: new Set(),
    markBotDeleted(id) {
      ctx.botDeleted.add(id);
      setTimeout(() => ctx.botDeleted.delete(id), 60e3).unref();
    },
  };
  return ctx;
}
