import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { xpToNext, totalXpFor, levelFromXp, progressBar, LevelStore, rewardsFor } from '../src/levels.js';
import { parseSchedule } from '../src/features/schedule.js';

test('levels: curve and conversions agree', () => {
  assert.equal(xpToNext(0), 100);
  assert.equal(xpToNext(1), 155);
  assert.equal(totalXpFor(5), 100 + 155 + 220 + 295 + 380);
  for (const lvl of [0, 1, 5, 10, 25]) assert.equal(levelFromXp(totalXpFor(lvl)).level, lvl);
  assert.deepEqual(levelFromXp(totalXpFor(3) + 10), { level: 3, current: 10, needed: xpToNext(3) });
});

test('levels: progress bar', () => {
  assert.equal(progressBar(0, 100), '▱▱▱▱▱▱▱▱▱▱');
  assert.equal(progressBar(50, 100), '▰▰▰▰▰▱▱▱▱▱');
  assert.equal(progressBar(100, 100), '▰▰▰▰▰▰▰▰▰▰');
});

test('levels: XP once per cooldown, level-ups reported, saved on flush', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'modbot-')), 'levels.json');
  const store = new LevelStore(path, { min: 50, max: 50, cooldownSeconds: 60 });
  const t = 1_800_000_000_000; // a realistic "now"
  assert.deepEqual(store.award('g', 'u', t), { gained: 50, level: 0, leveledUp: false }, 'first message always counts');
  assert.equal(store.award('g', 'u', t + 30_000), null, 'still on cooldown');
  assert.deepEqual(store.award('g', 'u', t + 61_000), { gained: 50, level: 1, leveledUp: true }, '100 XP = level 1');
  store.award('g', 'other', t);
  assert.deepEqual(store.ranking('g').map((r) => r.userId), ['u', 'other']);
  store.flush();
  assert.equal(new LevelStore(path).get('g', 'u').xp, 100);
});

test('levels: rewards unlock at their level', () => {
  const rewards = [{ level: 5, role: 'Trusted' }, { level: 20, role: 'Veteran' }];
  assert.deepEqual(rewardsFor(4, rewards), []);
  assert.deepEqual(rewardsFor(5, rewards).map((r) => r.role), ['Trusted']);
  assert.deepEqual(rewardsFor(25, rewards).map((r) => r.role), ['Trusted', 'Veteran']);
});

test('schedule: parses once and repeating, rejects bad input', () => {
  assert.deepEqual(parseSchedule(['in', '2h', '<#123>', 'Game', 'night!']), { repeat: false, ms: 7_200_000, channelId: '123', text: 'Game night!' });
  assert.equal(parseSchedule(['every', '1d', '<#9>', 'Daily', 'tip']).repeat, true);
  assert.match(parseSchedule(['every', '5m', '<#9>', 'x']), /at least `10m`/);
  assert.match(parseSchedule(['at', '2h', '<#9>', 'x']), /Start with `in`/);
  assert.match(parseSchedule(['in', 'soon', '<#9>', 'x']), /time like/);
  assert.match(parseSchedule(['in', '2h', 'hangout', 'x']), /Mention the channel/);
  assert.match(parseSchedule(['in', '2h', '<#9>']), /Add the message/);
});
