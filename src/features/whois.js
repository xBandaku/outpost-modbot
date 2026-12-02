// !whois @user: everything staff know about a member in one card: account and join dates, roles,
// active timeout/mute/temp-ban, warnings, case counts and the latest cases, staff notes, level, and
// whether their name looks like someone banned here recently. Works for people who already left too.
import { PermissionFlags as P } from '@fluxerjs/core';
import { accountAgeDays, formatAge } from '../raid.js';
import { CASE_ICONS } from '../cases.js';

const ts = (ms, style = 'R') => `<t:${Math.floor(ms / 1000)}:${style}>`;

/** The lines of the !whois card, from plain data (kept separate so it can be tested). */
export function whoisLines({ userId, member, cases = [], warnings = { active: 0, total: 0, expireDays: 0 }, punish = {}, level = null, alt = null, now = Date.now(), prefix = '!' }) {
  const lines = [];
  const age = accountAgeDays(userId, now);
  lines.push(`🗓️ **Account:** created ${formatAge(age)} ago${age < 7 ? ' ⚠️ *new account*' : ''}`);
  if (member) {
    lines.push(`📥 **Joined:** ${member.joinedAt && !isNaN(member.joinedAt) ? ts(member.joinedAt.getTime()) : 'unknown'}${member.nick ? ` · nickname **${member.nick}**` : ''}`);
    const roles = [...(member.roles?.cache?.values?.() ?? [])].filter((r) => r.id !== member.guild?.id).sort((a, b) => (b.position ?? 0) - (a.position ?? 0));
    lines.push(`🎭 **Roles (${roles.length}):** ${roles.length ? roles.slice(0, 15).map((r) => `<@&${r.id}>`).join(' ') : 'none'}`);
  } else {
    lines.push('🚪 **Not in the server** (left, kicked or banned)');
  }

  // Anything running right now.
  const active = [];
  const timeout = member?.communicationDisabledUntil;
  if (timeout && timeout.getTime() > now) active.push(`🔇 timed out until ${ts(timeout.getTime())}`);
  if (punish.muted) active.push(`🤐 muted${punish.mutedUntil ? ` until ${ts(punish.mutedUntil)}` : ' (until unmuted)'}`);
  if (punish.tempbanUntil && punish.tempbanUntil > now) active.push(`🔨 temp-banned until ${ts(punish.tempbanUntil)}`);
  if (active.length) lines.push(`⏳ **Active:** ${active.join(' · ')}`);

  lines.push(`⚠️ **Warnings:** ${warnings.active} active${warnings.total > warnings.active ? ` (${warnings.total} total; older ones expired after ${warnings.expireDays} days)` : ''}`);

  const real = cases.filter((c) => c.type !== 'note');
  const notes = cases.filter((c) => c.type === 'note');
  if (real.length) {
    const counts = {};
    for (const c of real) counts[c.type] = (counts[c.type] ?? 0) + 1;
    lines.push(`📂 **Cases (${real.length}):** ${Object.entries(counts).map(([t, n]) => `${CASE_ICONS[t] ?? '•'} ${n} ${t}`).join(' · ')}`);
    lines.push(real.slice(-3).reverse().map((c) => `> \`#${c.id}\` ${CASE_ICONS[c.type] ?? '•'} **${c.type}** · ${c.reason.slice(0, 80)} · ${c.at.slice(0, 10)}`).join('\n'));
  } else {
    lines.push('📂 **Cases:** none ✨');
  }
  if (notes.length) lines.push(`📌 **Staff notes (${notes.length}):**\n${notes.slice(-2).reverse().map((n) => `> ${n.reason.slice(0, 120)} · <@${n.moderatorId}>`).join('\n')}`);
  if (level) lines.push(`⭐ **Level ${level.level}** · ${level.xp} XP${level.rank ? ` · rank #${level.rank}` : ''}`);
  if (alt) lines.push(`🕵️ **Name looks like** **${alt.name}** (<@${alt.entry.userId}>), banned ${formatAge((now - alt.entry.at) / 864e5)} ago: ${alt.why}`);
  lines.push(`\n\`${prefix}history <@${userId}>\` for every case`);
  return lines;
}

export function setupWhois(ctx) {
  const { config } = ctx;
  ctx.command({
    name: 'whois', category: 'Moderation', perm: P.ModerateMembers, usage: 'whois @user',
    description: 'one card with a member\'s record: cases, warnings, notes, roles, level, alt match',
    run: async ({ message, guild, args }) => {
      const userId = ctx.targetId(message, args[0]);
      if (!userId) return message.reply(`Usage: \`${config.prefix}whois @user\` (or their user ID).`);
      const member = await guild.members.resolve(userId).catch(() => null);
      const user = member?.user ?? (await ctx.resolveUser(guild, userId).catch(() => null));
      const w = ctx.warnings;
      const lines = whoisLines({
        userId, member,
        cases: ctx.cases?.forUser(guild.id, userId) ?? [],
        warnings: { active: w?.active(guild.id, userId).length ?? 0, total: w?.list(guild.id, userId).length ?? 0, expireDays: w?.expireDays ?? 0 },
        punish: ctx.punishmentState?.(guild.id, userId) ?? {},
        level: ctx.levelOf?.(guild.id, userId) ?? null,
        alt: user ? ctx.altMatch?.(guild.id, user) ?? null : null,
        prefix: config.prefix,
      });
      await message.reply({ embeds: [ctx.card({
        kind: 'info', title: `🔎 ${user?.globalName || user?.username || 'Unknown user'}`, author: user ?? undefined,
        summary: `<@${userId}> · \`${userId}\``,
        details: lines,
      })] });
    },
  });
}
