// !setup: gets a new server ready. Creates whatever is missing (never changes what already exists):
// staff log channels, the Muted role (blocked from talking everywhere), #verify and #tickets with their
// panels when those features are on. Then runs the permission self-check. Safe to run again.
import { ChannelType } from '@fluxerjs/core';

export function setupChannelPermissions(P, guild, botId, staffRoles, staffOnly) {
  const bot = { id: botId, type: 1, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.AddReactions, P.ManageMessages, P.ReadMessageHistory] };
  if (staffOnly) return [
    { id: guild.id, type: 0, deny: [P.ViewChannel] },
    ...staffRoles.map((role) => ({ id: role.id, type: 0, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AddReactions] })),
    bot,
  ];
  return [
    { id: guild.id, type: 0, allow: [P.ViewChannel, P.ReadMessageHistory, P.AddReactions], deny: [P.SendMessages] },
    bot,
  ];
}

export function setupWizard(ctx) {
  const { config, PermissionFlags: P } = ctx;
  const ROLE = 0;

  ctx.command({
    name: 'setup', category: 'Setup', perm: P.ManageGuild, usage: 'setup',
    description: 'create the channels and roles this bot needs (safe to run again)',
    run: async ({ message, guild }) => {
      const done = [];
      const problems = [];
      const me = guild.members.me ?? (await guild.members.fetchMe());
      const staffRoles = (config.roles?.staff ?? []).map((n) => ctx.findRole(guild, n)).filter(Boolean);
      const step = async (label, fn) => {
        try { await fn(); } catch (err) { problems.push(`${label}: ${err.message}`); }
      };

      // ---- roles ----
      let muted = ctx.findRole(guild, config.roles.muted);
      if (!muted) {
        await step(`create @${config.roles.muted}`, async () => {
          muted = await guild.createRole({ name: config.roles.muted, permissions: '0', reason: '!setup' });
          done.push(`🤐 Created role **${muted.name}**`);
        });
      }
      if ((config.verification?.enabled || config.autoRole) && !ctx.findRole(guild, config.roles.member)) {
        await step(`create @${config.roles.member}`, async () => {
          const r = await guild.createRole({ name: config.roles.member, permissions: '0', reason: '!setup' });
          done.push(`👤 Created role **${r.name}**`);
        });
      }

      // ---- private staff channels ----
      const staffOnly = () => setupChannelPermissions(P, guild, me.id, staffRoles, true);
      const wanted = [
        [config.channels.modLog, 'cases, joins, server changes'],
        [config.channels.automodLog, 'automod, reports, alerts'],
        config.logging?.enabled && [config.logging.messageChannel, 'edited and deleted messages'],
        config.modmail?.enabled && [config.modmail.channel, 'modmail, appeals, transcripts'],
      ].filter(Boolean);
      let category = null;
      for (const [name, topic] of wanted) {
        if (!name || /^\d{5,}$/.test(name) || ctx.findChannel(guild, name)) continue; // a bare ID is a deleted channel: don't create one named after it
        await step(`create #${name}`, async () => {
          if (!category) {
            category = guild.channels.find((c) => c.type === ChannelType.GuildCategory && c.name.toLowerCase() === 'moderation')
              ?? await guild.createChannel({ name: 'Moderation', type: ChannelType.GuildCategory, permissionOverwrites: staffOnly() });
          }
          await guild.createChannel({ name, type: ChannelType.GuildText, topic, parentId: category.id, permissionOverwrites: staffOnly() });
          done.push(`🔒 Created staff channel **#${name}**`);
        });
      }

      // ---- public channels with panels ----
      const panelChannel = async (name, topic, command) => {
        if (ctx.findChannel(guild, name)) return;
        await step(`create #${name}`, async () => {
          const ch = await guild.createChannel({
            name, type: ChannelType.GuildText, topic,
            permissionOverwrites: setupChannelPermissions(P, guild, me.id, [], false),
          });
          await ctx.commands.get(command)?.run({ guild, message: { id: `setup-${name}`, channelId: ch.id, delete: async () => {}, reply: async () => {} } });
          done.push(`📌 Created **#${name}** and posted its panel`);
        });
      };
      if (config.verification?.enabled) await panelChannel(config.verification.channel ?? 'verify', 'React on the message below to get access.', 'verifypanel');
      if (config.tickets?.enabled) await panelChannel('tickets', 'Open a private ticket with staff.', 'ticketpanel');

      // ---- Muted role: blocked from talking in every channel ----
      if (muted) {
        let changed = 0;
        const failed = [];
        for (const ch of guild.channels.values()) {
          if (ch.permissionOverwrites?.cache?.get(muted.id)) continue; // leave existing setups alone
          const voice = ch.type === ChannelType.GuildVoice;
          const deny = voice ? [P.Speak].filter(Boolean) : [P.SendMessages, P.AddReactions].filter(Boolean);
          if (ch.type !== ChannelType.GuildText && !voice && ch.type !== ChannelType.GuildCategory) continue;
          await ch.permissionOverwrites.edit(muted.id, { type: ROLE, deny }).then(() => { changed++; }).catch(() => failed.push(`<#${ch.id}>`));
        }
        if (changed) done.push(`🤐 **${muted.name}** can no longer talk or react in ${changed} channel(s)`);
        if (failed.length) problems.push(`block ${muted.name} in ${failed.join(', ')} (the bot isn't allowed to change permissions there; add a ${muted.name} override by hand that denies Send messages and Add reactions)`);
      }

      const after = (await ctx.selfCheck?.(guild).catch(() => [])) ?? [];
      const lines = [
        done.length ? done.join('\n') : '✅ Nothing was missing.',
        problems.length && `\n⚠️ **Couldn't do:**\n${problems.join('\n')}\n(The bot's role needs **Manage channels** and **Manage roles**, and must sit above the roles it manages.)`,
        after.length && `\n⚠️ **Still missing permissions:**\n${after.join('\n')}`,
        `\nNext: check \`${config.prefix}settings\`, and point anything at your own channels with \`${config.prefix}set\`.`,
      ].filter(Boolean);
      await message.reply(lines.join('\n').slice(0, 3900));
      await ctx.offerAutoDelete?.(guild, message.channelId, message.author.id); // how long bot replies stay
    },
  });
}
