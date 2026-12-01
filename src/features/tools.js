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

  ctx.command({
    name: 'lockdown', category: 'Moderation', perm: P.ManageRoles, usage: 'lockdown [#channel] [reason]',
    description: 'stop members talking in a channel (staff can still talk)',
    run: async ({ message, guild, moderator, args }) => {
      const channel = await targetChannel(message, args);
      if (!channel?.permissionOverwrites) return message.reply("I can't lock that channel.");
      if (locks.data[channel.id]) return message.reply(`<#${channel.id}> is already locked. Use \`${config.prefix}unlock\`.`);
      const reason = args.slice(channelArg(args[0]) ? 1 : 0).join(' ') || 'No reason given';

      // Remember @everyone's current override so !unlock restores it exactly.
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

      locks.data[channel.id] = { hadOverwrite: !!prev, allow: String(before.allow), deny: String(before.deny), staffAdded, by: moderator.id, at: Date.now() };
      locks.save();
      await client.channels.send(channel.id, { embeds: [ctx.card({ kind: 'danger', title: '🔒 Channel locked', summary: `Only staff can talk here for now.\n📝 **Reason:** ${reason}` })] });
      if (channel.id !== message.channelId) await message.reply(`🔒 Locked <#${channel.id}>.`);
      await ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'danger', title: '🔒 Channel locked', author: moderator.user,
        summary: `<@${moderator.id}> locked <#${channel.id}>.`, details: [`📝 **Reason:** ${reason}`],
      }));
    },
  });

  ctx.command({
    name: 'unlock', category: 'Moderation', perm: P.ManageRoles, usage: 'unlock [#channel]', description: 'undo a lockdown',
    run: async ({ message, guild, moderator, args }) => {
      const channel = await targetChannel(message, args);
      const saved = channel && locks.data[channel.id];
      if (!saved) return message.reply("That channel isn't locked.");
      if (saved.hadOverwrite) {
        await channel.permissionOverwrites.edit(guild.id, { type: ROLE, allow: BigInt(saved.allow), deny: BigInt(saved.deny) });
      } else {
        await channel.permissionOverwrites.delete(guild.id);
      }
      for (const roleId of saved.staffAdded ?? []) await channel.permissionOverwrites.delete(roleId).catch(() => {});
      delete locks.data[channel.id];
      locks.save();
      await client.channels.send(channel.id, { embeds: [ctx.card({ kind: 'create', title: '🔓 Channel unlocked', summary: 'Everyone can talk here again.' })] });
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
    name: 'reload', category: 'Setup', perm: P.ManageGuild, usage: 'reload', description: 'apply config.json changes without restarting',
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
