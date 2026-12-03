// Verification gate: new members get no Member role until they react ✅ on the panel in #verify.
// Spam bots join and post without reading anything, so they never get past this.
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';
import { accountAgeDays, formatAge } from '../raid.js';

export function verificationRoleIsSafe(guild, role, P) {
  const restricted = P.Administrator | P.ManageGuild | P.ManageRoles | P.ManageChannels | P.ManageMessages | P.BanMembers | P.KickMembers | P.ModerateMembers | P.ManageWebhooks | P.MentionEveryone;
  return !!role && role.id !== guild.id && !role.managed
    && (BigInt(role.permissions?.bitfield ?? role.permissions ?? 0) & restricted) === 0n;
}

export function setupVerification(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const v = ctx.live(() => config.verification ?? {});
  const EMOJI = v.emoji ?? '✅';
  const store = new JsonFile(join(ctx.dataDir, 'verification.json'), { panels: [] });
  store.data.dashboardPanels ??= {};
  const strip = (e) => (e ?? '').replace(/️/g, '');

  ctx.verificationPanelPreview = () => ({
    message: v.message ?? `React with ${EMOJI} below to confirm you're a real person and unlock the rest of the server.`,
    emoji: EMOJI,
  });
  ctx.postVerificationPanel = async (guild, channelId, roleId = null) => {
    const { message } = ctx.verificationPanelPreview();
    const panel = await client.channels.send(channelId, { embeds: [ctx.card({
      kind: 'info', title: `👋 Welcome to ${guild.name}!`,
      summary: message, details: ['By reacting you agree to follow the server rules.'],
    })], allowedMentions: { parse: [] } });
    try {
      await panel.react(EMOJI);
      store.data.panels.push(panel.id);
      if (roleId) store.data.dashboardPanels[panel.id] = { guildId: guild.id, roleId };
      try { store.save(); } catch (error) {
        store.data.panels = store.data.panels.filter((id) => id !== panel.id);
        delete store.data.dashboardPanels[panel.id];
        throw error;
      }
    } catch (error) {
      await panel.delete?.().catch(() => {});
      throw error;
    }
    return panel;
  };

  ctx.command({
    name: 'verifypanel', category: 'Setup', perm: P.ManageGuild, usage: 'verifypanel',
    description: 'post the "react to get in" verification panel here',
    run: async ({ message, guild }) => {
      const role = ctx.findRole(guild, config.roles.member);
      if (!role) return message.reply(`The **${config.roles.member}** role doesn't exist, so there's nothing to give.`);
      await ctx.postVerificationPanel(guild, message.channelId);
      ctx.markBotDeleted(message.id);
      await message.delete().catch(() => {});
    },
  });

  /** "{#get-roles}" → a link that opens that channel (plain "#get-roles" if it doesn't exist). */
  const fillWelcome = (text, guild, member) => text
    .replaceAll('{server}', guild.name)
    .replaceAll('{user}', member.user?.globalName || member.user?.username || 'there')
    .replace(/\{#([\w-]+)\}/g, (_, name) => {
      const ch = ctx.findChannel(guild, name);
      return ch ? `[#${ch.name}](${ctx.appUrl}/channels/${guild.id}/${ch.id})` : `#${name}`;
    });
  ctx.fillWelcome = fillWelcome;

  // The bot's copy of a member's roles can lag behind, so a second ✅ may look like a new verification.
  // Remember who was welcomed recently so they never get the same DM twice.
  const welcomed = new Map(); // userId -> time
  async function sendWelcomeDM(guild, member) {
    const dm = v.welcomeDM ?? {};
    if (dm.enabled === false || !dm.message) return;
    if (Date.now() - (welcomed.get(member.id) ?? 0) < 864e5) return;
    welcomed.set(member.id, Date.now());
    // DMs can be closed; that must never undo or block verification.
    await member.user?.send?.(fillWelcome(dm.message, guild, member).slice(0, 2000)).catch(() => {});
  }

  client.on(Events.MessageReactionAdd, async (p) => {
    if (!v.enabled || p.userId === client.user.id || strip(p.emoji?.name) !== strip(EMOJI)) return;
    if (!store.data.panels.includes(p.messageId)) return;
    // Fall back to the server that owns the panel's channel (never just "the first server": wrong with several).
    const guild = client.guilds.get(p.reaction?.guildId) ?? ctx.guildOfChannel(p.channelId);
    if (!guild) return;
    // Take the reaction off so the panel stays clean and anyone kicked can verify again later.
    const panel = await client.channels.fetchMessage(p.channelId, p.messageId).catch(() => null);
    await panel?.removeReaction?.(EMOJI, p.userId).catch(() => {});

    try {
      const member = await guild.members.resolve(p.userId).catch(() => null);
      if (!member || member.user?.bot) return;
      const role = ctx.findRole(guild, config.roles.member);
      if (!role) return console.warn(`[verify] role "${config.roles.member}" not found`);
      const setup = store.data.dashboardPanels[p.messageId];
      if (setup && (setup.guildId !== guild.id || setup.roleId !== role.id || !verificationRoleIsSafe(guild, role, P))) return;
      if (member.roles.cache.has?.(role.id) ?? member.roles.has?.(role.id)) return; // already in

      const age = accountAgeDays(member.id);
      const minDays = v.minAccountAgeDays ?? 0;
      if (minDays > 0 && age < minDays) {
        ctx.stat?.('verifyRefused');
        await member.user.send?.(`Your account is too new to join **${guild.name}** yet. Please try again in ${Math.ceil(minDays - age)} day(s).`).catch(() => {});
        await ctx.log(guild, config.channels.modLog, ctx.card({
          kind: 'danger', title: '🚧 Verification refused', author: member.user,
          summary: `<@${member.id}> tried to verify but their account is only ${formatAge(age)} old (minimum ${minDays} days).`,
          footer: `User ID ${member.id}`,
        }));
        return;
      }

      await member.roles.add(role.id);
      ctx.stat?.('verify');
      await sendWelcomeDM(guild, member);
      await ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'create', title: '✅ Member verified', author: member.user,
        summary: `<@${member.id}> verified and got <@&${role.id}>.`,
        fields: [['Account age', formatAge(age)]], footer: `User ID ${member.id}`,
      }));
    } catch (err) {
      console.warn(`[verify] ${err.message}`);
    }
  });
}
