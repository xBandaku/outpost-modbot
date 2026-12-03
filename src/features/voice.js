// Voice extras:
// - Temporary rooms: joining "➕ Create a room" makes you your own voice channel next to it and moves you
//   in; the room is deleted once it's empty. !room name / !room limit change your room.
//   !tempvoice setup creates the hub. The bot needs Manage Channels and Move Members.
// - Stats channels: !statchannels setup makes a "📊 Server Stats" category with locked voice channels whose
//   names show the member and online counts, refreshed every 10 minutes.
import { join } from 'node:path';
import { Events, ChannelType, PermissionFlags as P } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';

export const TEMPVOICE_DEFAULTS = { enabled: true, hub: '➕ Create a room', name: "{user}'s room" };
export const STATS_DEFAULTS = { members: '👥 Members: {members}', online: '🟢 Online: {online}' };
const ROLE = 0;
const MEMBER = 1;
const EMPTY_GRACE_MS = 5000; // someone hopping out and back in doesn't lose the room

/** Fills {members} / {online} / {user} in a name template; Outpost names are at most 100 characters. */
export const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (m, k) => (values[k] ?? m)).slice(0, 100);

export function setupVoice(ctx, { now: clock = () => Date.now(), graceMs = EMPTY_GRACE_MS } = {}) {
  const { client, config } = ctx;
  const tv = () => ({ ...TEMPVOICE_DEFAULTS, ...(config.tempVoice ?? {}) });
  const store = new JsonFile(join(ctx.dataDir, 'voice.json'), { rooms: {}, statChannels: {} });
  store.data.rooms ??= {};
  store.data.statChannels ??= {};
  const where = new Map(); // "guildId:userId" -> voice channel id they're in (from voice state updates)
  const occupants = (guildId, channelId) => [...where.entries()].filter(([k, c]) => c === channelId && k.startsWith(`${guildId}:`)).length;
  const roomsOf = (g) => (store.data.rooms[g] ??= {});
  const pendingHubs = new Map();
  const findHub = (guild, name) => [...guild.channels.values()].find((channel) => channel.type === ChannelType.GuildVoice && channel.name === name);
  ctx.voiceOverview = (guild) => {
    const { enabled, hub, name } = tv();
    return {
      enabled, hub, name, graceMs, channel: findHub(guild, hub),
      rooms: Object.entries(store.data.rooms[guild.id] ?? {}).flatMap(([id, room]) => {
        const channel = guild.channels.get(id);
        return channel ? [{ id, name: channel.name, ownerId: room.ownerId, createdAt: room.createdAt }] : [];
      }),
    };
  };
  ctx.ensureVoiceHub = async (guild) => {
    const { hub } = tv();
    const existing = findHub(guild, hub);
    if (existing) return { channel: existing, created: false };
    if (pendingHubs.has(guild.id)) return { channel: await pendingHubs.get(guild.id), created: false };
    const category = [...guild.channels.values()].find((channel) => channel.type === ChannelType.GuildCategory && /voice/i.test(channel.name ?? ''));
    const creation = guild.createChannel({ name: hub, type: ChannelType.GuildVoice, parentId: category?.id });
    pendingHubs.set(guild.id, creation);
    try { return { channel: await creation, created: true }; }
    finally { pendingHubs.delete(guild.id); }
  };

  async function deleteIfEmpty(guild, channelId) {
    await new Promise((r) => setTimeout(r, graceMs));
    if (occupants(guild.id, channelId) > 0 || !roomsOf(guild.id)[channelId]) return false;
    const ch = guild.channels.get(channelId);
    try {
      await ch?.delete();
    } catch (err) {
      if (!ctx.isGone(err)) {
        console.warn(`[tempvoice] couldn't delete a room: ${err.message}`);
        return false;
      }
    }
    delete roomsOf(guild.id)[channelId];
    store.save();
    return true;
  }

  /** One voice state change: d = { guild_id, user_id, channel_id } (raw gateway data). */
  async function onVoice(d) {
    const guildId = d?.guild_id ?? d?.guildId;
    const userId = d?.user_id ?? d?.userId ?? d?.member?.user?.id;
    if (!guildId || !userId) return null;
    const guild = client.guilds?.get?.(guildId);
    if (!guild) return null;
    const key = `${guildId}:${userId}`;
    const before = where.get(key) ?? null;
    const after = d.channel_id ?? d.channelId ?? null;
    if (after) where.set(key, after); else where.delete(key);
    return ctx.withGuild(guild, async () => {
      const o = tv();
      let created = null;
      // Joined the hub: make their room and move them into it.
      const hub = guild.channels.get(after);
      if (o.enabled && hub?.type === ChannelType.GuildVoice && hub.name === o.hub && userId !== client.user?.id) {
        let room = null;
        try {
          const member = await guild.members.resolve(userId);
          if (typeof member?.move !== 'function') throw new Error('Member unavailable');
          const name = fill(o.name, { user: member.user?.globalName || member.user?.username || 'Someone' });
          room = await guild.createChannel({
            name, type: ChannelType.GuildVoice, parentId: hub.parentId ?? undefined,
            permissionOverwrites: [{ id: userId, type: MEMBER, allow: [P.ManageChannels, P.MoveMembers, P.Connect, P.ViewChannel] }],
          });
          roomsOf(guildId)[room.id] = { ownerId: userId, createdAt: clock() };
          store.save();
          await member.move(room.id);
          where.set(key, room.id);
          created = room;
        } catch (err) {
          console.warn(`[tempvoice] couldn't make a room: ${err.message} (needs Manage Channels and Move Members)`);
          // Made the room but couldn't move them in (e.g. they already left the hub): no leave event will
          // ever come for it, so remove it now instead of leaving an empty room behind.
          if (room && !created) await deleteIfEmpty(guild, room.id).catch(() => {});
        }
      }
      // Left a room: delete it once it's empty.
      if (before && before !== (created?.id ?? after) && roomsOf(guildId)[before]) await deleteIfEmpty(guild, before);
      return created;
    });
  }
  ctx.onVoice = onVoice;
  client.on?.(Events.VoiceStateUpdate, (d) => { onVoice(d).catch((e) => console.warn(`[tempvoice] ${e.message}`)); });

  // After a restart the bot doesn't know who is in which room: Outpost sends everyone's voice state once
  // per server on connect. Rebuild from that, then remove rooms that are gone or empty, which would
  // otherwise stay forever (nobody leaves an empty room, so it's never cleaned up).
  client.on?.(Events.VoiceStatesSync, ({ guildId, voiceStates } = {}) => {
    for (const v of voiceStates ?? []) if (v.channel_id && v.user_id) where.set(`${guildId}:${v.user_id}`, v.channel_id);
  });
  async function cleanupRooms() {
    let removed = 0;
    for (const guild of ctx.guildList()) {
      for (const id of Object.keys(store.data.rooms[guild.id] ?? {})) {
        if (!guild.channels.get(id)) { delete roomsOf(guild.id)[id]; removed++; continue; }
        if (await deleteIfEmpty(guild, id)) removed++;
      }
    }
    if (removed) store.save();
    return removed;
  }
  ctx.cleanupRooms = cleanupRooms;
  let cleaned = false;
  client.on?.(Events.Ready, () => {
    if (cleaned) return;
    cleaned = true;
    setTimeout(() => cleanupRooms().catch(() => {}), 30e3).unref?.(); // after the voice state sync has arrived
  });

  /** The room this person owns and is in, or null. */
  const myRoom = (guild, userId) => {
    const ch = where.get(`${guild.id}:${userId}`);
    const room = ch && roomsOf(guild.id)[ch];
    return room && room.ownerId === userId ? guild.channels.get(ch) : null;
  };

  ctx.command({
    name: 'room', category: 'Fun', usage: 'room name <text> | limit <0-99>', description: 'rename your temporary voice room or set how many can join',
    run: async ({ message, guild, args }) => {
      const room = myRoom(guild, message.author.id);
      if (!room) return message.reply(`You need to be in your own temporary room. Join **${tv().hub}** to get one.`);
      const sub = (args[0] ?? '').toLowerCase();
      try {
        if (sub === 'name' && args[1]) { await room.edit({ name: args.slice(1).join(' ').slice(0, 100) }); return message.reply(`🔊 Renamed your room to **${args.slice(1).join(' ').slice(0, 100)}**.`); }
        if (sub === 'limit' && /^\d{1,2}$/.test(args[1] ?? '')) { await room.edit({ userLimit: Number(args[1]) }); return message.reply(Number(args[1]) ? `🔒 Up to **${args[1]}** people can join your room.` : '🔓 Anyone can join your room.'); }
      } catch (err) {
        return message.reply(`I couldn't change it: ${err.message}`);
      }
      await message.reply(`Usage: \`${config.prefix}room name Chill zone\` or \`${config.prefix}room limit 4\` (0 = no limit).`);
    },
  });

  ctx.command({
    name: 'tempvoice', category: 'Setup', perm: P.ManageGuild, usage: 'tempvoice setup',
    description: 'create the "➕ Create a room" voice channel for temporary rooms',
    run: async ({ message, guild, args }) => {
      const o = tv();
      const existing = findHub(guild, o.hub);
      if (existing) return message.reply(`<#${existing.id}> already exists. Joining it makes a temporary room.`);
      if ((args[0] ?? '').toLowerCase() !== 'setup') return message.reply(`\`${config.prefix}tempvoice setup\` creates **${o.hub}**. Joining it gives you your own voice room, deleted when empty. The bot needs **Manage Channels** and **Move Members**.`);
      try {
        const { channel, created } = await ctx.ensureVoiceHub(guild);
        await message.reply(created ? `✅ Created <#${channel.id}>. Join it to get your own room.` : `<#${channel.id}> already exists. Joining it makes a temporary room.`);
      } catch (err) {
        await message.reply(`I couldn't create it: ${err.message}. The Bot role needs **Manage Channels**.`);
      }
    },
  });

  // ---------- stats channels ----------
  const statsOf = (g) => store.data.statChannels[g] ?? null;
  async function refreshStats(guild) {
    const s = statsOf(guild.id);
    if (!s) return 0;
    const t = { ...STATS_DEFAULTS, ...(config.statChannels ?? {}) };
    const values = { members: guild.memberCount ?? guild.members?.size ?? '?', online: guild.onlineCount ?? '?' };
    let renamed = 0;
    for (const [kind, id] of Object.entries({ members: s.members, online: s.online })) {
      const ch = id && guild.channels.get(id);
      if (!ch) continue;
      const name = fill(t[kind], values);
      if (ch.name === name) continue; // renames are rate-limited: only when the number changed
      await ch.edit({ name }).then(() => { renamed++; }).catch((e) => console.warn(`[stats] ${e.message}`));
    }
    return renamed;
  }
  ctx.refreshStats = refreshStats;
  setInterval(() => { for (const g of ctx.guildList()) ctx.withGuild(g, () => refreshStats(g)).catch(() => {}); }, 10 * 60e3).unref?.();

  ctx.command({
    name: 'statchannels', category: 'Setup', perm: P.ManageGuild, usage: 'statchannels setup | remove',
    description: 'voice channels that show the member and online counts',
    run: async ({ message, guild, args }) => {
      const sub = (args[0] ?? '').toLowerCase();
      const s = statsOf(guild.id);
      if (sub === 'remove') {
        if (!s) return message.reply('There are no stats channels.');
        for (const id of [s.members, s.online, s.category]) await guild.channels.get(id)?.delete?.().catch(() => {});
        delete store.data.statChannels[guild.id];
        store.save();
        return message.reply('🗑️ Removed the stats channels.');
      }
      if (sub !== 'setup') return message.reply(s ? `Stats channels are on. \`${config.prefix}statchannels remove\` deletes them.` : `\`${config.prefix}statchannels setup\` makes a **📊 Server Stats** category with member and online counts (updated every 10 minutes).`);
      if (s) return message.reply('Stats channels already exist.');
      const me = guild.members.me ?? (await guild.members.fetchMe?.().catch(() => null));
      // Nobody can join them; the bot keeps the right to rename them.
      const locked = [{ id: guild.id, type: ROLE, deny: [P.Connect] }, ...(me ? [{ id: me.id, type: MEMBER, allow: [P.ViewChannel, P.ManageChannels, P.Connect] }] : [])];
      try {
        const category = await guild.createChannel({ name: '📊 Server Stats', type: ChannelType.GuildCategory });
        const t = { ...STATS_DEFAULTS, ...(config.statChannels ?? {}) };
        const values = { members: guild.memberCount ?? '?', online: guild.onlineCount ?? '?' };
        const members = await guild.createChannel({ name: fill(t.members, values), type: ChannelType.GuildVoice, parentId: category.id, permissionOverwrites: locked });
        const online = await guild.createChannel({ name: fill(t.online, values), type: ChannelType.GuildVoice, parentId: category.id, permissionOverwrites: locked });
        store.data.statChannels[guild.id] = { category: category.id, members: members.id, online: online.id };
        store.save();
        await message.reply(`📊 Created stats channels in **${category.name}**. They update every 10 minutes. Move the category wherever you like.`);
      } catch (err) {
        await message.reply(`I couldn't create them: ${err.message}. The Bot role needs **Manage Channels**.`);
      }
    },
  });
}
