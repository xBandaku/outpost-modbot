import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RecentRemovals, auditShowsRemoval, snowflakeTime, AUDIT_KICK, AUDIT_BAN } from '../src/removals.js';

// Builds a snowflake ID that encodes the given time.
const idAt = (ms) => String((BigInt(ms) - 1420070400000n) << 22n);

test('snowflakeTime: decodes the Test Server server ID to its creation day', () => {
  assert.equal(new Date(snowflakeTime('1577092611250847744')).toISOString().slice(0, 10), '2026-11-30');
  assert.equal(snowflakeTime(idAt(1_800_000_000_000)), 1_800_000_000_000);
});

test('RecentRemovals: a mark is seen once, then consumed', () => {
  const r = new RecentRemovals(60_000);
  r.mark('u1', 0);
  assert.equal(r.take('u1', 1000), true);
  assert.equal(r.take('u1', 1000), false);
});

test('RecentRemovals: marks expire', () => {
  const r = new RecentRemovals(60_000);
  r.mark('u1', 0);
  assert.equal(r.take('u1', 61_000), false);
});

test('RecentRemovals: unmarked users count as leaving on their own', () => {
  assert.equal(new RecentRemovals().take('nobody'), false);
});

test('RecentRemovals: sweep drops expired marks', () => {
  const r = new RecentRemovals(1000);
  r.mark('a', 0);
  r.mark('b', 5000);
  r.sweep(2000);
  assert.deepEqual([...r.until.keys()], ['b']);
});

test('audit: a fresh kick or ban of this user counts', () => {
  const now = 1_800_000_000_000;
  assert.equal(auditShowsRemoval([{ id: idAt(now - 3000), actionType: AUDIT_KICK, targetId: 'u1' }], 'u1', now), true);
  assert.equal(auditShowsRemoval([{ id: idAt(now - 3000), actionType: AUDIT_BAN, targetId: 'u1' }], 'u1', now), true);
});

test('audit: an old kick does not hide a later voluntary leave', () => {
  const now = 1_800_000_000_000;
  const oldKick = { id: idAt(now - 3_600_000), actionType: AUDIT_KICK, targetId: 'u1' };
  assert.equal(auditShowsRemoval([oldKick], 'u1', now), false);
});

test('audit: other users and other actions are ignored', () => {
  const now = 1_800_000_000_000;
  const entries = [
    { id: idAt(now - 1000), actionType: AUDIT_KICK, targetId: 'someone-else' },
    { id: idAt(now - 1000), actionType: 25, targetId: 'u1' },
  ];
  assert.equal(auditShowsRemoval(entries, 'u1', now), false);
});
