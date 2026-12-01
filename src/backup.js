// Copies data/ into a dated folder somewhere else (OneDrive by default) and keeps the newest N copies.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, win32 } from 'node:path';

const SKIP = new Set(['scam-domains.json', 'dashboard-secret.key']); // the cookie-signing key never leaves the VPS

const NAME_RE = /^\d{4}-\d{2}-\d{2}_\d{4}(-\d+)?$/; // only folders we made are ever deleted

const stamp = (t) => {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
};

/**
 * Where backups go: BACKUP_DIR from .env (per machine), else the config value (with %OneDrive% expanded),
 * else OneDrive, else <project>/backups. BACKUP_DIR lets a PC and a VPS share one config.json.
 */
export function backupDir(configured, { env = process.env, projectRoot } = {}) {
  if (env.BACKUP_DIR?.trim()) configured = env.BACKUP_DIR.trim();
  if (configured) {
    const expanded = configured.replace(/%(\w+)%/g, (_, k) => env[k] ?? '');
    // A Windows path (C:\\...) is already absolute; resolving it on Linux glued it onto the working folder.
    return /^[a-zA-Z]:[\\/]/.test(expanded) ? win32.resolve(expanded) : resolve(expanded);
  }
  if (env.OneDrive) return join(env.OneDrive, 'Backups', 'outpost-modbot');
  return join(projectRoot, 'backups');
}

/**
 * Restore test: copies a backup into a temporary folder and loads it the way the bot would at startup
 * (every JSON file parsed, per-server parts merged). Nothing in data/ is touched.
 * Returns { ok, files, problems: [..], counts: { cases, warnedMembers, levelMembers, servers } }.
 */
export async function verifyBackup(folder) {
  const { JsonFile, openStores } = await import('./jsonfile.js');
  const { PARTITIONS } = await import('./partitions.js');
  const problems = [];
  let files = 0;
  if (!existsSync(folder)) return { ok: false, files, problems: [`${folder} does not exist`], counts: {} };
  const scratch = mkdtempSync(join(tmpdir(), 'modbot-restore-test-'));
  try {
    cpSync(folder, scratch, { recursive: true });
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) { walk(p); continue; }
        if (!name.endsWith('.json')) continue;
        files++;
        try { JSON.parse(readFileSync(p, 'utf8')); } catch (err) { problems.push(`${p.slice(scratch.length + 1)}: ${err.message}`); }
      }
    };
    walk(scratch);
    const loaded = {};
    for (const name of Object.keys(PARTITIONS)) {
      if (!existsSync(join(scratch, name)) && !existsSync(join(scratch, 'servers'))) continue;
      try {
        const f = new JsonFile(join(scratch, name), {});
        openStores.delete(f); // a test copy, not one of the bot's live stores
        loaded[name] = f.data;
      } catch (err) { problems.push(`${name}: ${err.message}`); }
    }
    const servers = existsSync(join(scratch, 'servers')) ? readdirSync(join(scratch, 'servers')).filter((n) => /^\d{5,}$/.test(n)).length : 0;
    const counts = {
      cases: loaded['cases.json']?.cases?.length ?? 0,
      warnedMembers: Object.keys(loaded['warnings.json'] ?? {}).length,
      levelMembers: Object.values(loaded['levels.json'] ?? {}).reduce((n, g) => n + Object.keys(g ?? {}).length, 0),
      servers,
    };
    return { ok: problems.length === 0 && files > 0, files, problems, counts };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Makes one backup and prunes old ones. Returns { path, files, bytes, removed }. Throws on failure. */
export function runBackup({ dataDir, destDir, keep = 14, now = Date.now() }) {
  if (!existsSync(dataDir)) throw new Error(`${dataDir} does not exist`);
  mkdirSync(destDir, { recursive: true });
  let target = join(destDir, stamp(now));
  if (existsSync(target)) target += `-${now % 1000}`;
  // *.tmp files are half-written saves; the scam list is re-downloaded anyway. Neither needs keeping.
  cpSync(dataDir, target, { recursive: true, filter: (src) => !src.endsWith('.tmp') && !SKIP.has(basename(src)) });

  let files = 0;
  let bytes = 0;
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const s = statSync(p);
      if (s.isDirectory()) walk(p); else { files++; bytes += s.size; }
    }
  };
  walk(target);
  writeFileSync(join(target, 'BACKUP-INFO.txt'), `Outpost Head Bot data backup\nMade: ${new Date(now).toString()}\nFiles: ${files}\nTo restore: stop the bot (./stop.sh, or pm2 stop modbot), copy these files into the project's data folder, start it again (./start.sh).\n`);

  const ours = readdirSync(destDir).filter((n) => NAME_RE.test(n) && statSync(join(destDir, n)).isDirectory()).sort();
  const removed = ours.slice(0, Math.max(0, ours.length - keep));
  for (const n of removed) rmSync(join(destDir, n), { recursive: true, force: true });
  return { path: target, files, bytes, removed: removed.length };
}
