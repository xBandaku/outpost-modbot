// Nightly backup of data/ (cases, warnings, levels, tickets, stats...) to OneDrive, keeping the last 14.
import { existsSync, readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { backupDir, runBackup } from '../backup.js';

const dayOf = (t) => new Date(t).toDateString();

export function setupBackup(ctx, { projectRoot = dirname(ctx.dataDir) } = {}) {
  const { config, PermissionFlags: P } = ctx;
  const cfg = { enabled: true, dir: null, hour: 3, keep: 14, ...(config.backup ?? {}) };
  const destDir = backupDir(cfg.dir, { projectRoot });
  let failedDay = null;

  /** Newest backup folder's day, or null (folder names start with YYYY-MM-DD). */
  const lastBackupDay = () => {
    if (!existsSync(destDir)) return null;
    const newest = readdirSync(destDir).filter((n) => /^\d{4}-\d{2}-\d{2}_/.test(n)).sort().at(-1);
    if (!newest) return null;
    const [y, m, d] = newest.slice(0, 10).split('-').map(Number);
    return dayOf(new Date(y, m - 1, d));
  };

  function backupNow(now = Date.now()) {
    ctx.stats?.flush?.(); // write pending counters first so the copy is current
    const r = runBackup({ dataDir: ctx.dataDir, destDir, keep: cfg.keep, now });
    console.log(`[backup] ${r.files} files (${Math.round(r.bytes / 1024)} KB) → ${r.path}${r.removed ? `, removed ${r.removed} old` : ''}`);
    return r;
  }

  async function tick(now = Date.now()) {
    if (!cfg.enabled || new Date(now).getHours() < cfg.hour) return;
    if (lastBackupDay() === dayOf(now) || failedDay === dayOf(now)) return;
    try {
      backupNow(now);
    } catch (err) {
      failedDay = dayOf(now); // one alert per day, not one every half hour
      console.warn(`[backup] failed: ${err.message}`);
      for (const guild of ctx.guildList()) {
        await ctx.withGuild(guild, () => ctx.log(guild, config.channels.modLog, ctx.card({
          kind: 'danger', title: '💾 Nightly backup failed',
          summary: `The bot couldn't back up its data. Cases, warnings and levels are not protected until this is fixed.`,
          details: [`⚠️ **Error:** ${err.message}`, `📁 **Backup folder:** \`${destDir}\``, `Try \`${config.prefix}backup\` after fixing it.`],
        })));
      }
    }
  }
  ctx.backupTick = tick;
  ctx.backupDir = destDir;
  setInterval(() => tick().catch(() => {}), 30 * 60e3).unref();
  setTimeout(() => tick().catch(() => {}), 2 * 60e3).unref(); // catch up if the PC was off at 3am

  ctx.command({
    name: 'backup', category: 'Setup', perm: P.ManageGuild, usage: 'backup', description: 'back up the bot\'s data right now',
    run: async ({ message }) => {
      try {
        const r = backupNow();
        await message.reply(`💾 Backed up ${r.files} files (${Math.round(r.bytes / 1024)} KB). Keeping the newest ${cfg.keep} backups.`);
      } catch (err) {
        await message.reply(`⚠️ Backup failed: ${err.message}`);
      }
    },
  });
}
