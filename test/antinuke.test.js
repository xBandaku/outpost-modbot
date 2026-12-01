import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NukeTracker } from '../src/antinuke.js';

test('antinuke: trips once when an account goes over the limit', () => {
  const t = new NukeTracker({ channelDelete: { count: 3, seconds: 30 } });
  const now = 1_800_000_000_000;
  assert.equal(t.record('a', 'channelDelete', now), null);
  assert.equal(t.record('a', 'channelDelete', now + 1000), null);
  assert.deepEqual(t.record('a', 'channelDelete', now + 2000), { kind: 'channelDelete', count: 3, seconds: 30 });
  assert.equal(t.record('a', 'channelDelete', now + 3000), null, 'same burst only reported once');
});

test('antinuke: slow, normal activity never trips', () => {
  const t = new NukeTracker({ ban: { count: 5, seconds: 60 } });
  const now = 1_800_000_000_000;
  for (let i = 0; i < 20; i++) assert.equal(t.record('mod', 'ban', now + i * 61_000), null);
});

test('antinuke: accounts and action kinds are counted separately', () => {
  const t = new NukeTracker({ kick: { count: 2, seconds: 60 }, ban: { count: 2, seconds: 60 } });
  const now = 1_800_000_000_000;
  assert.equal(t.record('a', 'kick', now), null);
  assert.equal(t.record('b', 'kick', now), null);
  assert.equal(t.record('a', 'ban', now), null);
  assert.ok(t.record('a', 'kick', now + 1));
  assert.equal(t.record('x', 'unknownKind', now), null);
});
