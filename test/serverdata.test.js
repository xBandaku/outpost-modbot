import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonFile, archiveGuild, restoreGuild, pruneArchives, serverSizes, openStores } from '../src/jsonfile.js';
import { splitData, mergeGuild, PARTITIONS } from '../src/partitions.js';

const A = '1577092611250847744';
const B = '1577123382955081728';
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const tmp = () => mkdtempSync(join(tmpdir(), 'modbot-sd-'));

test('splitData / mergeGuild round-trip every rule kind without losing anything', () => {
  const data = {
    next: 4,
    cases: [{ id: 1, guildId: A }, { id: 2, guildId: B }, { id: 3, guildId: A }],
  };
  const { global, guilds } = splitData(data, PARTITIONS['cases.json']);
  assert.deepEqual(global, { next: 4, cases: [] });
  assert.deepEqual(guilds[A].cases.map((c) => c.id), [1, 3]);
  let back = structuredClone(global);
  for (const part of Object.values(guilds)) back = mergeGuild(back, part, PARTITIONS['cases.json']);
  assert.deepEqual(back, data);

  const warn = { [`${A}:u1`]: [{ at: 'x' }], [`${B}:u2`]: [], legacy: [] };
  const w = splitData(warn, PARTITIONS['warnings.json']);
  assert.deepEqual(Object.keys(w.global), ['legacy'], 'entries without a server stay global');
  assert.deepEqual(Object.keys(w.guilds[A]), [`${A}:u1`]);

  const levels = { [A]: { u: { xp: 1 } }, [B]: { u: { xp: 2 } } };
  const l = splitData(levels, PARTITIONS['levels.json']);
  assert.deepEqual(l.global, {});
  assert.deepEqual(mergeGuild({}, l.guilds[B], PARTITIONS['levels.json']), { [B]: { u: { xp: 2 } } });
});

test('JsonFile: an old single file is copied to pre-split/, then saved per server and read back the same', () => {
  const dir = tmp();
  const legacy = { next: 3, cases: [{ id: 1, guildId: A, reason: 'a' }, { id: 2, guildId: B, reason: 'b' }] };
  writeFileSync(join(dir, 'cases.json'), JSON.stringify(legacy));
  const f = new JsonFile(join(dir, 'cases.json'), { next: 1, cases: [] });
  assert.ok(existsSync(join(dir, 'pre-split', 'cases.json')), 'untouched copy kept');
  f.save();
  assert.deepEqual(read(join(dir, 'cases.json')), { next: 3, cases: [] });
  assert.deepEqual(read(join(dir, 'servers', A, 'cases.json')).cases.map((c) => c.reason), ['a']);
  assert.deepEqual(read(join(dir, 'servers', B, 'cases.json')).cases.map((c) => c.reason), ['b']);
  const again = new JsonFile(join(dir, 'cases.json'), { next: 1, cases: [] });
  assert.deepEqual(again.data, legacy, 'merged back exactly');
  openStores.delete(f); openStores.delete(again);
});

test('leaving a server archives and drops its data; rejoining restores it; old archives are pruned', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'levels.json'), JSON.stringify({ [A]: { u1: { xp: 10 } }, [B]: { u2: { xp: 20 } } }));
  const f = new JsonFile(join(dir, 'levels.json'), {});
  f.save();
  assert.ok(serverSizes(dir)[A] > 0);

  const r = archiveGuild(dir, A, 1000);
  assert.ok(r.archived);
  assert.equal(f.data[A], undefined, 'dropped from memory');
  assert.ok(!existsSync(join(dir, 'servers', A)), 'its live folder is gone');
  assert.ok(existsSync(join(dir, 'servers', '_left', A, 'levels.json')));
  assert.deepEqual(f.data[B], { u2: { xp: 20 } }, 'other servers untouched');

  assert.equal(restoreGuild(dir, A), 1);
  assert.deepEqual(f.data[A], { u1: { xp: 10 } }, 'back after rejoining');
  assert.ok(!existsSync(join(dir, 'servers', '_left', A)));

  archiveGuild(dir, B, Date.now() - 31 * 864e5);
  assert.deepEqual(pruneArchives(dir, 30), [B]);
  assert.deepEqual(readdirSync(join(dir, 'servers', '_left')), []);
  openStores.delete(f);
});

test('backup restore test: a good backup reads back with counts; a corrupted file is reported', async () => {
  const { verifyBackup } = await import('../src/backup.js');
  const dir = tmp();
  writeFileSync(join(dir, 'cases.json'), JSON.stringify({ next: 3, cases: [{ id: 1, guildId: A }, { id: 2, guildId: B }] }));
  writeFileSync(join(dir, 'levels.json'), JSON.stringify({ [A]: { u1: { xp: 1 }, u2: { xp: 2 } } }));
  const good = await verifyBackup(dir);
  assert.equal(good.ok, true);
  assert.deepEqual([good.counts.cases, good.counts.levelMembers], [2, 2]);
  writeFileSync(join(dir, 'polls.json'), '{ broken');
  const bad = await verifyBackup(dir);
  assert.equal(bad.ok, false);
  assert.match(bad.problems.join('\n'), /polls\.json/);
  assert.deepEqual(readdirSync(dir).sort(), ['cases.json', 'levels.json', 'polls.json'], 'the backup itself is never changed');
});
