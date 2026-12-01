// Nightly backup of data/ (cases, warnings, levels, tickets, stats...) to backup.dir, keeping the last 14.
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { backupDir, runBackup, verifyBackup } from '../backup.js';
import { uploadOffsite, OFFSITE_DEFAULTS } from '../offsite.js';
import { saveAll } from '../jsonfile.js';

const dayOf = (t) => new Date(t).toDateString();

export function setupBackup(ctx, { projectRoot = dirname(ctx.dataDir), upload = uploadOffsite } = {}) {
  const { config } = ctx;
  const cfg = { enabled: true, dir: null, hour: 3, keep: 14, ...(config.backup ?? {}) };
  const destDir = backupDir(cfg.dir, { projectRoot });
  let failedDay = null;
  const offsite = { ...OFFSITE_DEFAULTS, ...(cfg.offsite ?? {}) };
  const offsiteState = { enabled: offsite.enabled, type: offsite.type, last: null, lastError: null, running: false };

  /** Copies a finished local backup off the VPS (rclone or S3). Never throws; alerts the mod log on failure. */
  async function sendOffsite(folder, { alert = true } = {}) {
    if (!offsite.enabled || offsiteState.running) return null;
    offsiteState.running = true;
    try {
      const r = await upload(folder, offsite);
      offsiteState.last = { at: Date.now(), ...r };
      offsiteState.lastError = null;
      console.log(`[backup] off-site copy → ${r.where} (${Math.round(r.bytes / 1024)} KB)${r.removed ? `, removed ${r.removed} old` : ''}`);
      return r;
    } catch (err) {
      offsiteState.lastError = { at: Date.now(), message: err.message };
      console.warn(`[backup] off-site copy failed: ${err.message}`);
      if (alert) {
        for (const guild of ctx.guildList()) {
          await ctx.withGuild(guild, () => ctx.log(guild, config.channels.modLog, ctx.card({
            kind: 'warning', title: '☁️ Off-site backup failed',
            summary: 'The local backup worked, but the copy off the VPS did not. Data is still safe on the VPS.',
            details: [`⚠️ **Error:** ${err.message}`, `🎯 **Target:** ${offsite.type === 'rclone' ? offsite.remote : `${offsite.bucket}/${offsite.prefix}`}`],
          }))).catch(() => {});
        }
      }
      return null;
    } finally { offsiteState.running = false; }
  }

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
    saveAll(); // and every per-server store
    const r = runBackup({ dataDir: ctx.dataDir, destDir, keep: cfg.keep, now });
    console.log(`[backup] ${r.files} files (${Math.round(r.bytes / 1024)} KB) → ${r.path}${r.removed ? `, removed ${r.removed} old` : ''}`);
    return r;
  }

  async function tick(now = Date.now()) {
    if (!cfg.enabled || new Date(now).getHours() < cfg.hour) return;
    if (lastBackupDay() === dayOf(now) || failedDay === dayOf(now)) return;
    try {
      const r = backupNow(now);
      await checkRestore(r.path);
      await sendOffsite(r.path);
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
  /** Restore test of a fresh backup; alerts the mod log if it couldn't be read back. */
  let lastVerify = null;
  async function checkRestore(folder) {
    const v = await verifyBackup(folder);
    lastVerify = { at: Date.now(), folder, ...v };
    if (v.ok) { console.log(`[backup] restore test OK: ${v.files} files, ${v.counts.cases} cases, ${v.counts.servers} server(s)`); return v; }
    console.warn(`[backup] restore test FAILED: ${v.problems.join('; ')}`);
    for (const guild of ctx.guildList()) {
      await ctx.withGuild(guild, () => ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'danger', title: '💾 Backup restore test failed',
        summary: 'Last night\'s backup was made, but reading it back as the bot would at startup failed. An older backup may be needed.',
        details: v.problems.slice(0, 8).map((p) => `⚠️ ${p}`),
      }))).catch(() => {});
    }
    return v;
  }
  ctx.lastRestoreTest = () => lastVerify;

  /** Newest local backup folder name ("2026-12-01_0300"), or null. */
  ctx.lastBackup = () => (existsSync(destDir) ? readdirSync(destDir).filter((n) => /^\d{4}-\d{2}-\d{2}_/.test(n)).sort().at(-1) ?? null : null);
  ctx.backupTick = tick;
  ctx.backupOffsite = offsiteState;
  ctx.backupDir = destDir;
  setInterval(() => tick().catch(() => {}), 30 * 60e3).unref();
  setTimeout(() => tick().catch(() => {}), 2 * 60e3).unref(); // catch up if the PC was off at 3am

  ctx.command({
    name: 'backup', category: 'Setup', perm: 'owner', usage: 'backup [verify]', description: 'back up the bot\'s data now, or test-restore the newest backup',
    run: async ({ message, args }) => {
      if (/^(verify|test|check)$/i.test(args[0] ?? '')) {
        const name = ctx.lastBackup();
        if (!name) return message.reply('There are no backups yet.');
        const v = await checkRestore(join(destDir, name));
        return message.reply(v.ok
          ? `✅ Restore test passed for \`${name}\`: ${v.files} files read back, ${v.counts.cases} cases, ${v.counts.warnedMembers} warned member(s), ${v.counts.levelMembers} member(s) with XP, ${v.counts.servers} server folder(s). Nothing in data/ was touched.`
          : `⚠️ Restore test failed for \`${name}\`:\n${v.problems.slice(0, 8).map((p) => `• ${p}`).join('\n')}`);
      }
      try {
        const r = backupNow();
        await message.reply(`💾 Backed up ${r.files} files (${Math.round(r.bytes / 1024)} KB). Keeping the newest ${cfg.keep} backups.${offsite.enabled ? ' ☁️ Copying it off the VPS now…' : ''}`);
        if (offsite.enabled) {
          const o = await sendOffsite(r.path, { alert: false });
          await message.reply(o ? `☁️ Off-site copy saved to \`${o.where}\`.` : `⚠️ Off-site copy failed: ${offsiteState.lastError?.message ?? 'busy'}`);
        }
      } catch (err) {
        await message.reply(`⚠️ Backup failed: ${err.message}`);
      }
    },
  });
}
