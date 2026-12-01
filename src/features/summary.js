// Weekly mod summary: every Monday morning (by default) a recap of the past 7 days goes to #logs.
// Other features call ctx.stat('name') to count events; cases come from the case store.
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { StatsStore, buildSummary, lastDueTime } from '../stats.js';

const DAY = 864e5;

export function setupSummary(ctx) {
  const { config, PermissionFlags: P } = ctx;
  const cfg = ctx.live(() => ({ enabled: true, channel: config.channels.modLog, weekday: 1, hour: 9, ...(config.summary ?? {}) }));
  const stats = new StatsStore(join(ctx.dataDir, 'stats.json'));
  ctx.stats = stats;
  ctx.stat = (name, n = 1) => stats.bump(name, n);
  setInterval(() => stats.flush(), 60e3).unref();
  ctx.onShutdown?.(() => stats.flush());

  function summaryCard(guild, from, to) {
    const days = Math.round((to - from) / DAY);
    const allCases = (ctx.cases?.file?.data?.cases ?? []).filter((c) => c.guildId === guild.id);
    const totals = stats.totals(from, to);
    const { title, lines } = buildSummary({
      cases: allCases, stats: totals, prevStats: stats.totals(from - (to - from), from), from, to, days,
    });
    // Busiest channels (messages counted per server and channel by the listener below).
    const prefix = `chan:${guild.id}:`;
    const busiest = Object.entries(totals).filter(([k]) => k.startsWith(prefix)).sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([k, n]) => `<#${k.slice(prefix.length)}> ${n}`);
    if (busiest.length) lines.push('', `💬 **Busiest channels:** ${busiest.join(' · ')}`);
    const appeals = ctx.appeals?.openFor?.(guild.id) ?? [];
    if (appeals.length) lines.push(`⚖️ **Open ban appeals:** ${appeals.length}${appeals.some((a) => a.waitingHours >= 48) ? ` (${appeals.filter((a) => a.waitingHours >= 48).length} waiting over 2 days)` : ''}`);
    return ctx.card({ kind: 'info', title, summary: lines.join('\n'), footer: `Compared with the ${days} days before · ${config.prefix}modsummary for any time` });
  }

  async function tick(now = Date.now()) {
    if (!cfg.enabled) return;
    const due = lastDueTime(now, cfg.weekday, cfg.hour);
    // First run ever: start counting from here instead of posting a near-empty summary straight away.
    if (stats.lastSummary === null) { stats.lastSummary = due; return; }
    if (stats.lastSummary >= due) return;
    stats.flush(now);
    for (const guild of ctx.guildList()) await ctx.withGuild(guild, () => ctx.log(guild, cfg.channel, summaryCard(guild, due - 7 * DAY, due)));
    stats.lastSummary = due; // after posting, so a crash mid-post retries instead of skipping the week
  }
  ctx.summaryTick = tick;
  // Count messages per channel for "busiest channels" (bots and DMs don't count).
  ctx.client.on?.(Events.MessageCreate, (message) => {
    if (message.guildId && !message.author?.bot) stats.bump(`chan:${message.guildId}:${message.channelId}`);
  });
  setInterval(() => tick().catch((e) => console.warn(`[summary] ${e.message}`)), 10 * 60e3).unref();
  setTimeout(() => tick().catch((e) => console.warn(`[summary] ${e.message}`)), 30e3).unref(); // catch up after a restart

  ctx.command({
    name: 'modsummary', category: 'Moderation', perm: P.ModerateMembers, usage: 'modsummary [days]',
    description: 'moderation summary for the last 7 days (or up to 60)',
    run: async ({ message, guild, args }) => {
      const days = Math.min(60, Math.max(1, Number.parseInt(args[0], 10) || 7));
      stats.flush();
      const now = Date.now();
      await message.reply({ embeds: [summaryCard(guild, now - days * DAY, now)] });
    },
  });
}
