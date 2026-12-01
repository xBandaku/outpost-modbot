import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupDir, runBackup } from '../src/backup.js';
import { createContext } from '../src/context.js';
import { setupBackup } from '../src/features/backup.js';

function fakeData() {
  const root = mkdtempSync(join(tmpdir(), 'modbot-'));
  const dataDir = join(root, 'data');
  mkdirSync(join(dataDir, 'sub'), { recursive: true });
  writeFileSync(join(dataDir, 'cases.json'), '{"cases":[1,2,3]}');
  writeFileSync(join(dataDir, 'sub', 'x.json'), '{}');
  writeFileSync(join(dataDir, 'warnings.json.tmp'), 'half-written');
  return { root, dataDir, destDir: join(root, 'dest') };
}

test('backupDir: config path (with %OneDrive%), else OneDrive, else project/backups', () => {
  assert.equal(backupDir('%OneDrive%\\Bot', { env: { OneDrive: 'C:\\Users\\x\\OneDrive' } }), 'C:\\Users\\x\\OneDrive\\Bot');
  assert.match(backupDir(null, { env: { OneDrive: 'C:\\OD' } }), /OD[\\/]Backups[\\/]outpost-modbot$/);
  assert.match(backupDir(null, { env: {}, projectRoot: 'C:\\proj' }), /proj[\\/]backups$/);
  assert.equal(backupDir('/srv/backups', { env: { BACKUP_DIR: 'C:\\pc\\backups' } }), 'C:\\pc\\backups', 'BACKUP_DIR beats config');
});

test('runBackup copies data (not .tmp files) into a dated folder with restore notes', () => {
  const { dataDir, destDir } = fakeData();
  const r = runBackup({ dataDir, destDir, now: new Date(2026, 11, 1, 3, 0).getTime() });
  assert.match(r.path, /2026-12-01_0300$/);
  assert.equal(readFileSync(join(r.path, 'cases.json'), 'utf8'), '{"cases":[1,2,3]}');
  assert.ok(existsSync(join(r.path, 'sub', 'x.json')));
  assert.ok(!existsSync(join(r.path, 'warnings.json.tmp')));
  assert.equal(r.files, 2);
  assert.match(readFileSync(join(r.path, 'BACKUP-INFO.txt'), 'utf8'), /To restore/);
});

test('runBackup keeps only the newest N and never touches other folders', () => {
  const { dataDir, destDir } = fakeData();
  mkdirSync(join(destDir, 'my important stuff'), { recursive: true });
  for (let d = 1; d <= 5; d++) runBackup({ dataDir, destDir, keep: 3, now: new Date(2026, 11, d, 3).getTime() });
  assert.deepEqual(readdirSync(destDir).sort(), ['2026-12-03_0300', '2026-12-04_0300', '2026-12-05_0300', 'my important stuff']);
});

test('nightly tick: waits for the hour, runs once a day, alerts once if it fails', async () => {
  const { root, dataDir } = fakeData();
  const posted = [];
  const logs = { id: 'logs', name: 'logs' };
  const guild = { id: 'g', channels: { find: (fn) => [logs].find(fn) } };
  const client = { guilds: new Map([['g', guild]]), channels: { send: async (_id, p) => { posted.push(p); return {}; } } };
  const config = { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'logs' }, backup: { dir: join(root, 'out'), hour: 3, keep: 14 } };
  const ctx = createContext({ client, config, dataDir });
  setupBackup(ctx, { projectRoot: root });

  await ctx.backupTick(new Date(2026, 11, 1, 2, 30).getTime());
  assert.ok(!existsSync(join(root, 'out')), 'not before 3am');
  await ctx.backupTick(new Date(2026, 11, 1, 3, 10).getTime());
  await ctx.backupTick(new Date(2026, 11, 1, 3, 40).getTime());
  assert.equal(readdirSync(join(root, 'out')).length, 1, 'once per day');

  // Make the source vanish: the next day's backup fails, with exactly one alert.
  ctx.dataDir = join(root, 'missing');
  const failCtx = createContext({ client, config, dataDir: join(root, 'missing') });
  setupBackup(failCtx, { projectRoot: root });
  await failCtx.backupTick(new Date(2026, 11, 2, 3, 10).getTime());
  await failCtx.backupTick(new Date(2026, 11, 2, 3, 40).getTime());
  assert.equal(posted.length, 1);
  assert.match(posted[0].embeds[0].data?.title ?? posted[0].embeds[0].title, /backup failed/);
});
