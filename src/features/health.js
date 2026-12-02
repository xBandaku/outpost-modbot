// Keeps the bot alive through network blips and tells staff when it was down.
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';
import { formatDuration } from '../automod.js';

export function setupHealth(ctx) {
  const { client, config } = ctx;
  const state = new JsonFile(join(ctx.dataDir, 'state.json'), { cleanExit: true, lastBeat: null });

  // Read how the previous run ended, then mark this run as "not yet cleanly stopped".
  const previous = { ...state.data };
  state.data.cleanExit = false;
  state.data.startedAt = Date.now();
  state.save();

  // A heartbeat file: after a crash it tells roughly when the bot went down.
  const beat = setInterval(() => {
    state.data.lastBeat = Date.now();
    state.save();
  }, 60e3);
  beat.unref();

  // ---------- connection drops: log them instead of crashing ----------
  // An 'error' event with no listener makes Node throw and exit. With these, Fluxer.js reconnects by itself.
  let downSince = null;
  client.on(Events.Error, (err) => console.warn(`[gateway] ${err?.message ?? err}`));
  client.on(Events.ShardError, (id, err) => console.warn(`[gateway] shard ${id}: ${err?.message ?? err}`));
  client.on(Events.ShardDisconnect, (_shard, code) => {
    downSince ??= Date.now();
    console.warn(`[gateway] disconnected (code ${code}); reconnecting...`);
  });
  client.on(Events.ShardReconnecting, () => console.log('[gateway] reconnecting...'));

  async function backOnline() {
    if (!downSince) return;
    const ms = Date.now() - downSince;
    downSince = null;
    console.log(`[gateway] back online after ${formatDuration(Math.max(1000, Math.round(ms / 1000) * 1000))}`);
    if (ms < (config.health?.alertAfterSeconds ?? 60) * 1000) return; // short blips aren't worth a ping
    for (const guild of ctx.guildList()) {
      await ctx.withGuild(guild, async () => {
        await ctx.log(guild, config.channels.automodLog, ctx.card({
          kind: 'update', title: '🔌 Connection restored',
          summary: `Outpost Head Bot lost its connection for about **${formatDuration(Math.round(ms / 60e3) * 60e3 || 60e3)}**. Automod and logging were paused during that time.`,
        }));
      });
    }
  }
  client.on(Events.ShardResumed, backOnline);
  client.on(Events.Resumed, backOnline);

  /** Ready fires before each server's channel list arrives; wait (up to 30s) until it's there. */
  async function loaded(guild) {
    for (let i = 0; i < 60 && !(guild.name && guild.channels.size); i++) await new Promise((r) => setTimeout(r, 500));
    return guild;
  }
  ctx.loaded = loaded;
  /** For !botstatus: when this run started and the last crash (if any). */
  ctx.health = { startedAt: state.data.startedAt, lastCrash: () => state.data.lastCrash ?? null };

  // ---------- after a crash, tell staff when the bot came back ----------
  let crashReported = false;
  client.on(Events.Ready, async () => {
    backOnline();
    // Ready can fire more than once per start, so report the crash only once.
    if (previous.cleanExit !== false || crashReported) return;
    crashReported = true;
    const downFrom = previous.lastBeat ?? previous.startedAt;
    const gap = downFrom ? Date.now() - downFrom : null;
    const ago = gap ? ` about **${formatDuration(Math.max(60e3, Math.round(gap / 60e3) * 60e3))}** ago` : '';
    const cause = previous.lastError ? `Last error: \`${String(previous.lastError).split('\n')[0].replace(/`/g, "'").slice(0, 300)}\`` : null;
    const where = 'Details are in the bot log (`pm2 logs modbot` on a PC, `docker logs outpost-headbot` on the VPS).';
    state.data.lastCrash = { at: downFrom ?? Date.now(), error: previous.lastError ?? null };
    state.data.lastError = null;
    state.save();
    for (const g of ctx.guildList()) {
      const guild = await loaded(g);
      await ctx.log(guild, ctx.logTo(guild, 'bot', config.channels.automodLog), ctx.card({
        kind: 'danger', title: '⚠️ Bot restarted after a crash',
        summary: `Outpost Head Bot stopped unexpectedly${ago} and has restarted.`,
        details: [cause, 'Messages sent while it was down were not checked by automod or logged.', where].filter(Boolean),
      }));
    }
    // Bot owners also get a DM, so a crash is noticed even if nobody reads the log channel.
    for (const id of ctx.botOwnerIds?.() ?? []) {
      const user = await client.users?.resolve?.(id).catch(() => null);
      await user?.send?.(`⚠️ **Outpost Head Bot restarted after a crash**${ago ? ` (it went down${ago})` : ''}.${cause ? `\n${cause}` : ''}\n${where}`).catch(() => {});
    }
  });

  // ---------- clean shutdown (pm2 restart/stop sends SIGINT) ----------
  async function shutdown(signal) {
    console.log(`Shutting down (${signal})...`);
    // Save what is only in memory (stats counters, levels, feed state) before exiting.
    for (const fn of ctx.shutdownHooks ?? []) { try { await fn(); } catch (err) { console.warn(`[shutdown] ${err.message}`); } }
    state.data.cleanExit = true;
    state.save();
    await client.destroy?.().catch(() => {});
    process.exit(0);
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  // On Windows pm2 can't send signals, so it sends a 'shutdown' message (shutdown_with_message in ecosystem.config.cjs).
  process.on('message', (msg) => { if (msg === 'shutdown') shutdown('pm2 shutdown'); });

  // A bug in one handler shouldn't take the whole bot down.
  process.on('unhandledRejection', (reason) => console.error('[unhandledRejection]', reason));
  process.on('uncaughtException', (err) => {
    console.error('[uncaughtException]', err);
    // Remember what killed us, so the "restarted after a crash" notice can say why.
    try { state.data.lastError = String(err?.message ?? err).slice(0, 500); state.save(); } catch { /* best effort */ }
    // State may be broken after an uncaught exception, so exit and let pm2 restart cleanly.
    process.exit(1);
  });
}
