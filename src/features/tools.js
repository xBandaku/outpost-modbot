// Staff tools: !lockdown / !unlock, !slowmode, and !reload for config changes without a restart.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JsonFile } from '../jsonfile.js';
import { lockBits, parseSlowmode, channelArg } from '../lockdown.js';

export function setupTools(ctx, { configPath }) {
  const { client, config, PermissionFlags: P } = ctx;
  const locks = new JsonFile(join(ctx.dataDir, 'lockdowns.json'), {});
  // Thread permissions aren't named in this Fluxer.js version, so only include the flags that exist.
  const LOCK_BITS = ['SendMessages', 'AddReactions', 'SendMessagesInThreads', 'CreatePublicThreads', 'CreatePrivateThreads']
    .map((n) => P[n]).filter((b) => typeof b === 'bigint').reduce((a, b) => a | b, 0n);
  const ROLE = 0; // overwrite type for roles

  async function targetChannel(message, args) {
    const id = channelArg(args[0]) ?? message.channelId;
    const channel = await client.channels.resolve(id).catch(() => null);
    // A <#id> from another server must not be lockable from here.
    const gid = channel?.guildId ?? channel?.guild?.id;
    return channel && (!gid || !message.guildId || gid === message.guildId) ? channel : null;
  }

  /** Locks one channel (members can't talk, staff can). Returns false if it was already locked. */
  async function lockChannel(guild, channel, moderator, reason, { announce = true } = {}) {
    if (locks.data[channel.id]) return false;
    // Remember @everyone's current override so unlocking restores it exactly.
    const prev = channel.permissionOverwrites.cache.get(guild.id);
    const before = { allow: prev?.allow.bitfield ?? 0n, deny: prev?.deny.bitfield ?? 0n };
    const after = lockBits(before.allow, before.deny, LOCK_BITS);
    await channel.permissionOverwrites.edit(guild.id, { type: ROLE, allow: after.allow, deny: after.deny });
    // Staff roles without their own override get one, so they can keep talking.
    const staffAdded = [];
    for (const name of config.roles.staff ?? []) {
      const role = ctx.findRole(guild, name);
      if (!role || channel.permissionOverwrites.cache.get(role.id)) continue;
      await channel.permissionOverwrites.edit(role.id, { type: ROLE, allow: P.SendMessages | P.AddReactions }).catch(() => {});
      staffAdded.push(role.id);
    }
    locks.data[channel.id] = { guildId: guild.id, hadOverwrite: !!prev, allow: String(before.allow), deny: String(before.deny), staffAdded, by: moderator.id, at: Date.now(), reason };
    locks.save();
    if (announce) await client.channels.send(channel.id, { embeds: [ctx.card({ kind: 'danger', title: '🔒 Channel locked', summary: `Only staff can talk here for now.\n📝 **Reason:** ${reason}` })] }).catch(() => {});
    return true;
  }

  /** Undoes a lock exactly as it was. Returns false if the channel wasn't locked. */
  async function unlockChannel(guild, channel, { announce = true } = {}) {
    const saved = locks.data[channel.id];
    if (!saved) return false;
    if (saved.hadOverwrite) await channel.permissionOverwrites.edit(guild.id, { type: ROLE, allow: BigInt(saved.allow), deny: BigInt(saved.deny) });
    else await channel.permissionOverwrites.delete(guild.id);
    for (const roleId of saved.staffAdded ?? []) await channel.permissionOverwrites.delete(roleId).catch(() => {});
    delete locks.data[channel.id];
    locks.save();
    if (announce) await client.channels.send(channel.id, { embeds: [ctx.card({ kind: 'create', title: '🔓 Channel unlocked', summary: 'Everyone can talk here again.' })] }).catch(() => {});
    return true;
  }

  /**
   * The channels a server-wide lockdown covers: text channels everyone can see and talk in,
   * minus the bot's own log channels. Private and staff channels are left alone.
   */
  function publicChannels(guild) {
    const logRefs = [config.channels?.modLog, config.channels?.automodLog, config.logging?.channel, config.logging?.messageChannel, ...Object.values(config.logging?.routes ?? {})].filter(Boolean);
    const out = [];
    for (const ch of guild.channels.values?.() ?? []) {
      if (![0, 5].includes(ch.type) || !ch.permissionOverwrites) continue; // text and announcement channels
      if (ctx.inChannelList(ch, logRefs, guild)) continue;
      const everyone = ch.permissionOverwrites.cache.get(guild.id);
      const denied = BigInt(everyone?.deny?.bitfield ?? 0n);
      if ((denied & P.ViewChannel) || (denied & P.SendMessages)) continue; // hidden or already read-only
      out.push(ch);
    }
    return out;
  }
  ctx.lockChannel = lockChannel;
  ctx.unlockChannel = unlockChannel;
  ctx.publicChannels = publicChannels;

  ctx.command({
    name: 'lockdown', category: 'Moderation', perm: P.ManageRoles, usage: 'lockdown [#channel | all | test] [reason]',
    description: 'stop members talking in a channel, or in every public channel with `all` (staff can still talk)',
    run: async ({ message, guild, moderator, args }) => {
      const first = (args[0] ?? '').toLowerCase();
      const second = (args[1] ?? '').toLowerCase();
      if (first === 'test' || first === 'preview' || (first === 'all' && (second === 'test' || second === 'preview'))) {
        // Dry run: which channels `lockdown all` would lock and which log channels it protects. Nothing is changed.
        const targets = publicChannels(guild);
        const shown = targets.slice(0, 40).map((c) => `<#${c.id}>`).join(' ');
        const logRefs = [config.channels?.modLog, config.channels?.automodLog, config.logging?.channel, config.logging?.messageChannel, ...Object.values(config.logging?.routes ?? {})].filter(Boolean);
        const kept = [...new Set(logRefs.map((r) => ctx.findChannel(guild, r)?.id).filter(Boolean))].map((id) => `<#${id}>`).join(' ');
        return message.reply(`🧪 **Lockdown test** (nothing was locked)
\`${config.prefix}lockdown all\` would lock **${targets.length}** channel${targets.length === 1 ? '' : 's'}: ${shown || '(none)'}${targets.length > 40 ? ` … and ${targets.length - 40} more` : ''}
Left open for staff logs: ${kept || '(no log channels found)'}`.slice(0, 1900));
      }
      if (first === 'all') {
        const reason = args.slice(1).join(' ') || 'Server lockdown';
        const targets = publicChannels(guild);
        if (!targets.length) return message.reply('There are no public channels to lock (or they are all locked already).');
        const done = [];
        const failed = [];
        for (const ch of targets) {
          const ok = await lockChannel(guild, ch, moderator, reason).catch(() => null);
          if (ok) done.push(ch.id);
          else if (ok === null) failed.push(ch.id);
        }
        await message.reply(`🔒 **Server lockdown:** locked ${done.length} channel${done.length === 1 ? '' : 's'}${failed.length ? `, couldn't lock ${failed.map((id) => `<#${id}>`).join(' ')} (the bot needs Manage roles there)` : ''}. Undo with \`${config.prefix}unlock all\`.`);
        await ctx.log(guild, config.channels.modLog, ctx.card({
          kind: 'danger', title: '🔒 Server lockdown', author: moderator.user,
          summary: `<@${moderator.id}> locked **${done.length}** public channel${done.length === 1 ? '' : 's'}.`,
          details: [`📝 **Reason:** ${reason}`, done.length ? `📍 ${done.map((id) => `<#${id}>`).join(' ')}` : null].filter(Boolean),
        }));
        return;
      }
      const channel = await targetChannel(message, args);
      if (!channel?.permissionOverwrites) return message.reply("I can't lock that channel.");
      const reason = args.slice(channelArg(args[0]) ? 1 : 0).join(' ') || 'No reason given';
      if (!(await lockChannel(guild, channel, moderator, reason))) return message.reply(`<#${channel.id}> is already locked. Use \`${config.prefix}unlock\`.`);
      if (channel.id !== message.channelId) await message.reply(`🔒 Locked <#${channel.id}>.`);
      await ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'danger', title: '🔒 Channel locked', author: moderator.user,
        summary: `<@${moderator.id}> locked <#${channel.id}>.`, details: [`📝 **Reason:** ${reason}`],
      }));
    },
  });

  ctx.command({
    name: 'unlock', category: 'Moderation', perm: P.ManageRoles, usage: 'unlock [#channel | all]', description: 'undo a lockdown (one channel, or every locked channel with `all`)',
    run: async ({ message, guild, moderator, args }) => {
      if ((args[0] ?? '').toLowerCase() === 'all') {
        // Every channel the bot locked in this server (older locks have no guildId: match by channel).
        const ids = Object.entries(locks.data).filter(([id, l]) => l.guildId === guild.id || (!l.guildId && guild.channels.get(id))).map(([id]) => id);
        if (!ids.length) return message.reply('Nothing is locked.');
        let n = 0;
        for (const id of ids) {
          const ch = guild.channels.get(id);
          if (!ch) { delete locks.data[id]; continue; } // the channel was deleted meanwhile
          if (await unlockChannel(guild, ch).catch(() => false)) n++;
        }
        locks.save();
        await message.reply(`🔓 Unlocked ${n} channel${n === 1 ? '' : 's'}.`);
        await ctx.log(guild, config.channels.modLog, ctx.card({ kind: 'create', title: '🔓 Lockdown lifted', author: moderator.user, summary: `<@${moderator.id}> unlocked **${n}** channel${n === 1 ? '' : 's'}.` }));
        return;
      }
      const channel = await targetChannel(message, args);
      if (!channel || !(await unlockChannel(guild, channel))) return message.reply("That channel isn't locked.");
      if (channel.id !== message.channelId) await message.reply(`🔓 Unlocked <#${channel.id}>.`);
      await ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'create', title: '🔓 Channel unlocked', author: moderator.user, summary: `<@${moderator.id}> unlocked <#${channel.id}>.`,
      }));
    },
  });

  ctx.command({
    name: 'slowmode', category: 'Moderation', perm: P.ManageMessages, usage: 'slowmode 10s|5m|off [#channel]',
    description: 'limit how often members can post',
    run: async ({ message, guild, moderator, args }) => {
      const secs = parseSlowmode(args[0]);
      if (secs === null) return message.reply(`Usage: \`${config.prefix}slowmode 10s\` (or 5m, 1h, off; max 6h)`);
      const channel = await targetChannel(message, args.slice(1));
      if (!channel) return message.reply("I can't find that channel.");
      try {
        await channel.edit({ rateLimitPerUser: secs });
      } catch (err) {
        return message.reply(`I couldn't change slowmode (${err.message}). The Bot role needs the **Manage channels** permission for this.`);
      }
      await message.reply(secs ? `🐢 Slowmode in <#${channel.id}> is now **${args[0]}**.` : `🐇 Slowmode is off in <#${channel.id}>.`);
      await ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'update', title: '🐢 Slowmode changed', author: moderator.user,
        summary: `<@${moderator.id}> set slowmode in <#${channel.id}> to **${secs ? args[0] : 'off'}**.`,
      }));
    },
  });

  ctx.command({
    name: 'reload', category: 'Setup', perm: 'owner', usage: 'reload', description: 'apply config.json changes without restarting',
    run: async ({ message }) => {
      let fresh;
      try {
        fresh = JSON.parse(readFileSync(configPath, 'utf8'));
      } catch (err) {
        return message.reply(`❌ config.json has an error, nothing changed: ${err.message}`);
      }
      // Replace the settings in place, so every feature sees the new values.
      if (ctx.settings) {
        ctx.settings.replaceDefaults(fresh); // per-server !set changes stay on top of the new defaults
      } else {
        for (const key of Object.keys(config)) delete config[key];
        Object.assign(config, fresh);
      }
      await message.reply('✅ Reloaded config.json. (Spam and raid limits take effect after a restart.)');
    },
  });
}
