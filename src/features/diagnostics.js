// !apistats: how the API request queue is doing (requests, 429s, retries, waits) and cache hits.
export function setupDiagnostics(ctx) {
  const { PermissionFlags: P } = ctx;
  ctx.command({
    name: 'apistats', category: 'Setup', perm: P.ManageGuild, usage: 'apistats', description: 'API rate-limit queue and cache numbers',
    run: async ({ message }) => {
      const s = ctx.api?.stats?.();
      if (!s) return message.reply('The request queue is not running.');
      const audit = ctx.auditCache ? `${ctx.auditCache.hits} hit / ${ctx.auditCache.misses} miss` : 'off';
      const top = s.topLimited.length ? s.topLimited.map(([k, n]) => `\`${k}\` ×${n}`).join(', ') : 'none';
      await message.reply({ embeds: [ctx.card({
        kind: 'info', title: '📡 API queue',
        summary: 'Every request goes through one queue that keeps the bot under Outpost\'s rate limits.',
        fields: [
          ['Requests', s.requests], ['429s', `${s.limited} (${s.globalLimited} global)`], ['Retried', s.retries],
          ['Network retries', s.transientRetries], ['Failed', s.failed], ['Longest queue wait', `${s.maxWaitMs} ms`],
          ['Queued now', s.queued], ['Activity-log cache', audit],
        ],
        details: [`🚦 **Most rate-limited routes:** ${top}`],
      })] });
    },
  });
}
