import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ladderFrom, stepFor, parsePunishment, describeLadder } from '../src/punish.js';
import { WarningStore } from '../src/store.js';

test('without a custom ladder, the old timeoutAt / kickAt settings still apply', () => {
  const ladder = ladderFrom({ timeoutAt: 3, timeoutMinutes: 60, kickAt: 5 });
  assert.deepEqual(stepFor(ladder, 3), { action: 'timeout', ms: 3600e3 });
  assert.equal(stepFor(ladder, 4), null);
  assert.deepEqual(stepFor(ladder, 5), { action: 'kick' });
  assert.deepEqual(stepFor(ladder, 7), { action: 'kick' }, 'past the top, a removing step repeats');
});

test('a custom ladder replaces it', () => {
  const ladder = ladderFrom({ timeoutAt: 3, kickAt: 5, punishments: { 2: { action: 'mute', ms: 7200e3 }, 4: { action: 'ban' } } });
  assert.equal(stepFor(ladder, 3), null);
  assert.deepEqual(stepFor(ladder, 2), { action: 'mute', ms: 7200e3 });
  assert.deepEqual(stepFor(ladder, 9), { action: 'ban' });
  assert.deepEqual(describeLadder(ladder), ['**2** warnings → mute for 2h', '**4** warnings → ban (permanent)']);
});

test('a timeout at the top does not repeat forever', () => {
  assert.equal(stepFor({ 3: { action: 'timeout', ms: 60e3 } }, 4), null);
});

test('parsePunishment validates input', () => {
  assert.deepEqual(parsePunishment(['3', 'mute', '2h']), { count: 3, step: { action: 'mute', ms: 7200e3 } });
  assert.deepEqual(parsePunishment(['5', 'ban']), { count: 5, step: { action: 'ban' } });
  assert.deepEqual(parsePunishment(['5', 'none']), { count: 5, step: { action: 'none' } });
  assert.match(parsePunishment(['0', 'ban']).error, /1 to 50/);
  assert.match(parsePunishment(['3', 'explode']).error, /one of/);
  assert.match(parsePunishment(['3', 'timeout']).error, /needs a duration/);
  assert.match(parsePunishment(['3', 'timeout', '40d']).error, /28 days/);
  assert.match(parsePunishment(['3', 'kick', '1h']).error, /doesn't take a duration/);
});

test('pardon removes the newest active warnings only', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'modbot-')), 'w.json');
  const old = new Date(Date.now() - 40 * 864e5).toISOString();
  writeFileSync(path, JSON.stringify({ 'g:u': [{ reason: 'old', at: old }, { reason: 'a', at: new Date().toISOString() }, { reason: 'b', at: new Date().toISOString() }] }));
  const store = new WarningStore(path, { expireDays: 30 });
  assert.equal(store.pardon('g', 'u', 1), 1);
  assert.deepEqual(store.list('g', 'u').map((w) => w.reason), ['old', 'a']);
  assert.equal(store.pardon('g', 'u', 5), 1, 'expired ones are not counted or removed');
  assert.deepEqual(store.list('g', 'u').map((w) => w.reason), ['old']);
  assert.equal(store.pardon('g', 'u', 1), 0);
});
