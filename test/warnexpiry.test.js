import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WarningStore } from '../src/store.js';

const DAY = 864e5;
const tmp = () => join(mkdtempSync(join(tmpdir(), 'modbot-')), 'warnings.json');
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

test('config.json is valid and sets warnings.expireDays', () => {
  const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
  assert.equal(config.warnings.expireDays, 30);
});

test('expired warnings stop counting but stay on record', () => {
  const path = tmp();
  writeFileSync(path, JSON.stringify({ 'g:u1': [
    { reason: 'old one', moderatorId: 'm', at: ago(45) },
    { reason: 'old two', moderatorId: 'm', at: ago(31) },
    { reason: 'recent', moderatorId: 'm', at: ago(2) },
  ] }));
  const store = new WarningStore(path, { expireDays: 30 });
  assert.equal(store.list('g', 'u1').length, 3, 'history kept');
  assert.deepEqual(store.active('g', 'u1').map((w) => w.reason), ['recent']);
  // A new warning makes 2 active, not 4: no 3-warning timeout for someone who behaved for a month.
  assert.equal(store.add('g', 'u1', { reason: 'new', moderatorId: 'm' }), 2);
});

test('expireDays 0 (or unset) means warnings never expire', () => {
  const path = tmp();
  writeFileSync(path, JSON.stringify({ 'g:u1': [{ reason: 'ancient', moderatorId: 'm', at: ago(900) }] }));
  assert.equal(new WarningStore(path).active('g', 'u1').length, 1);
  assert.equal(new WarningStore(path, { expireDays: 0 }).add('g', 'u1', { reason: 'x', moderatorId: 'm' }), 2);
});

test('a warning exactly at the edge still counts until it is past the limit', () => {
  const store = new WarningStore(tmp(), { expireDays: 30 });
  const now = Date.now();
  assert.equal(store.isExpired({ at: new Date(now - 30 * DAY).toISOString() }, now), false);
  assert.equal(store.isExpired({ at: new Date(now - 30 * DAY - 1000).toISOString() }, now), true);
});
