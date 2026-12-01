// Weekly mod summary: every Monday morning (by default) a recap of the past 7 days goes to #logs.
// Other features call ctx.stat('name') to count events; cases come from the case store.
import { join } from 'node:path';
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
    const { title, lines } = buildSummary({
      cases: allCases, stats: stats.totals(from, to), prevStats: stats.totals(from - (to - from), from), from, to, days,
    });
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
