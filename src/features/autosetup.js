// !autosetup: looks at this server (channels, roles, member count), shows what it would set, and
// changes nothing until the admin who asked reacts ✅ (❌ or 3 minutes of silence cancels).
// It only changes settings (like !set); creating missing channels/roles stays with !setup.
import { Events, PermissionFlags } from '@fluxerjs/core';
import { planAutoSetup } from '../autosetup.js';
import { SETTABLE, getPath } from '../settings.js';

const YES = '✅';
const NO = '❌';
const TIMEOUT_MS = 3 * 60e3;
const PERM_NAMES = ['Administrator', 'ManageGuild', 'BanMembers', 'KickMembers', 'ModerateMembers', 'ManageMessages'];

/** The plain facts the planner needs, from a live guild. */
export function snapshotGuild(guild, me) {
  const roleList = [...(guild.roles?.values?.() ?? [])];
  const botRoleIds = me ? [...(me.roles?.cache?.keys?.() ?? [])] : [];
  return {
    memberCount: guild.memberCount ?? 0,
    channels: [...(guild.channels?.values?.() ?? [])].map((c) => ({ id: c.id, name: c.name, type: c.type })),
    roles: roleList.map((r) => {
      let bits = 0n;
      try { bits = BigInt(r._permissions ?? r.permissions?.bitfield ?? 0); } catch { /* none */ }
      const admin = (bits & PermissionFlags.Administrator) !== 0n;
      return { id: r.id, name: r.name, position: r.position ?? 0, managed: !!r.managed, perms: new Set(PERM_NAMES.filter((p) => admin || (bits & PermissionFlags[p]) !== 0n)) };
    }).filter((r) => r.id !== guild.id),
    botRoleIds,
  };
}

export function setupAutoSetup(ctx) {
  const { client, config } = ctx;
  const pending = new Map(); // summary message id -> { guildId, userId, changes, channelId, timer }

  async function apply(p) {
    for (const c of p.changes) ctx.settings.set(p.guildId, SETTABLE[c.setting].path, c.value, { by: p.userId, source: '!autosetup' });
    return p.changes.length;
  }

  client.on(Events.MessageReactionAdd, async (r) => {
    const p = pending.get(r.messageId);
    if (!p || r.userId !== p.userId) return;
    const emoji = r.emoji?.name;
    if (emoji !== YES && emoji !== NO) return;
    pending.delete(r.messageId);
    clearTimeout(p.timer);
    if (emoji === NO) {
      await client.channels.send(p.channelId, '❌ Auto-setup cancelled; nothing was changed.').catch(() => {});
      return;
    }
    const n = await apply(p);
    await client.channels.send(p.channelId, `✅ Applied ${n} setting${n === 1 ? '' : 's'}. See them with \`${config.prefix}settings\`; undo any one with \`${config.prefix}set <name> reset\`.${p.notes.length ? ` Next: run \`${config.prefix}setup\` to create what's missing.` : ''}`).catch(() => {});
  });

  ctx.autoSetup = { pending, apply };

  ctx.command({
    name: 'autosetup', category: 'Setup', perm: PermissionFlags.ManageGuild, usage: 'autosetup',
    description: 'suggest settings from your channels, roles and size; apply with ✅',
    run: async ({ message, guild, moderator }) => {
      const me = guild.members?.me ?? (await guild.members?.fetchMe?.().catch(() => null));
      const current = ctx.settings?.for?.(guild.id) ?? config;
      const plan = planAutoSetup(snapshotGuild(guild, me), (name) => getPath(current, SETTABLE[name]?.path ?? name));
      const card = autoSetupCard(guild, plan, config.prefix);
      if (!plan.changes.length) {
        const r = await message.reply({ embeds: [card] });
        await ctx.offerAutoDelete?.(guild, message.channelId, moderator.id);
        return r;
      }
      const sent = await client.channels.send(message.channelId, { embeds: [card] });
      await sent.react(YES).catch(() => {});
      await sent.react(NO).catch(() => {});
      const timer = setTimeout(() => {
        if (pending.delete(sent.id)) client.channels.send(message.channelId, '⌛ Auto-setup timed out; nothing was changed. Run it again when ready.').catch(() => {});
      }, TIMEOUT_MS);
      timer.unref?.();
      pending.set(sent.id, { guildId: guild.id, userId: moderator.id, changes: plan.changes, notes: plan.notes, channelId: message.channelId, timer });
      await ctx.offerAutoDelete?.(guild, message.channelId, moderator.id);
      return sent;
    },
  });

  function autoSetupCard(guild, plan, prefix) {
    const { stats } = plan;
    const lines = plan.changes.map((c) => `• \`${c.setting}\` → **${c.display}** · ${c.why}`);
    return ctx.card({
      kind: 'info',
      title: `🧭 Auto-setup for ${guild.name}`,
      summary: `Looked at **${stats.members}** members, **${stats.channels}** text channels and **${stats.roles}** roles (${stats.staffRoles} with mod powers).`,
      details: [
        plan.changes.length ? `**Suggested changes (${plan.changes.length}):**\n${lines.join('\n')}` : '✨ Everything already matches what I would pick. Nothing to change.',
        plan.notes.length ? `\n**Also:**\n${plan.notes.map((n) => `• ${n}`).join('\n')}` : null,
        plan.changes.length ? `\nReact ${YES} to apply all of these, or ${NO} to cancel. Only you can confirm; it expires in 3 minutes. Nothing changes until then.` : null,
      ].filter(Boolean),
      footer: `Undo any one later with ${prefix}set <name> reset`,
    });
  }
  ctx.autoSetupCard = autoSetupCard;
}
