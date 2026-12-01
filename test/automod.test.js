import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SpamTracker, checkMessage, findInvite, findBannedWord, isMostlyCaps,
  countMentions, parseDuration, formatDuration,
} from '../src/automod.js';
import { WarningStore } from '../src/store.js';

const settings = JSON.parse(readFileSync(new URL('../config.json', import.meta.url))).automod;
const msg = (content, extra = {}) => ({ content, author: { id: 'u1' }, mentions: [], mentionRoles: [], ...extra });

test('spam: flags a flood of messages inside the window', () => {
  const t = new SpamTracker({ maxMessages: 5, perSeconds: 5, duplicateLimit: 99 });
  for (let i = 0; i < 5; i++) assert.equal(t.record('u1', `msg ${i}`, 1000 + i), null);
  assert.equal(t.record('u1', 'msg 6', 1006), 'flood');
});

test('spam: messages spread out over time are fine', () => {
  const t = new SpamTracker({ maxMessages: 5, perSeconds: 5, duplicateLimit: 99 });
  for (let i = 0; i < 20; i++) assert.equal(t.record('u1', `msg ${i}`, i * 2000), null);
});

test('spam: flags the same message repeated', () => {
  const t = new SpamTracker({ maxMessages: 99, perSeconds: 5, duplicateLimit: 3 });
  assert.equal(t.record('u1', 'buy now', 0), null);
  assert.equal(t.record('u1', 'BUY  now', 100), null);
  assert.equal(t.record('u1', 'buy now', 200), 'duplicate');
});

test('spam: users are tracked separately', () => {
  const t = new SpamTracker({ maxMessages: 2, perSeconds: 5, duplicateLimit: 99 });
  t.record('a', 'x', 0); t.record('a', 'y', 1);
  assert.equal(t.record('b', 'z', 2), null);
});

test('spam: sweep drops idle users', () => {
  const t = new SpamTracker({ maxMessages: 5, perSeconds: 5, duplicateLimit: 3 });
  t.record('u1', 'hi', 0);
  t.sweep(10_000);
  assert.equal(t.history.size, 0);
});

test('invites: blocks other servers, allows Outpost', () => {
  const allowed = ['outpost.unknowngamer.dev'];
  assert.ok(findInvite('join discord.gg/abc123 now', allowed));
  assert.ok(findInvite('https://discord.com/invite/xyz', allowed));
  assert.ok(findInvite('https://other.example/invite/abc', allowed));
  assert.equal(findInvite('https://outpost.unknowngamer.dev/invite/j77CeZD6', allowed), null);
  assert.equal(findInvite('check https://youtube.com/watch?v=1', allowed), null);
});

test('invites: works when called repeatedly (no stuck regex state)', () => {
  for (let i = 0; i < 3; i++) assert.ok(findInvite('discord.gg/abc', []));
});

test('banned words: whole words only', () => {
  assert.equal(findBannedWord('you are a scam', ['scam']), 'scam');
  assert.equal(findBannedWord('SCAM!', ['scam']), 'scam');
  assert.equal(findBannedWord('scampi is tasty', ['scam']), null);
  assert.equal(findBannedWord('anything', []), null);
});

test('caps: needs enough letters and a high share of capitals', () => {
  assert.equal(isMostlyCaps('WHY IS NOBODY ANSWERING ME', 80, 15), true);
  assert.equal(isMostlyCaps('OK LOL', 80, 15), false);
  assert.equal(isMostlyCaps('This Is A Normal Title Case Sentence', 80, 15), false);
});

test('mentions: counts unique users, roles and @everyone', () => {
  const m = msg('', { mentions: [{ id: '1' }, { id: '1' }, { id: '2' }], mentionRoles: ['r'], mentionEveryone: true });
  assert.equal(countMentions(m), 4);
});

test('checkMessage: clean message passes', () => {
  const t = new SpamTracker(settings.spam);
  assert.equal(checkMessage(msg('hey, anyone up for a game tonight?'), settings, t), null);
});

test('checkMessage: mass mention triggers a timeout', () => {
  const users = Array.from({ length: 6 }, (_, i) => ({ id: String(i) }));
  const hit = checkMessage(msg('hi', { mentions: users }), settings, new SpamTracker(settings.spam));
  assert.equal(hit.rule, 'Mass mention');
  assert.equal(hit.timeout, true);
});

test('checkMessage: invite is deleted but not timed out', () => {
  const hit = checkMessage(msg('discord.gg/raid'), settings, new SpamTracker(settings.spam));
  assert.equal(hit.rule, 'Invite link');
  assert.equal(hit.timeout, false);
});

test('checkMessage: banned word from config', () => {
  const hit = checkMessage(msg('free nitro here'), { ...settings, bannedWords: ['free nitro'] }, new SpamTracker(settings.spam));
  assert.equal(hit.rule, 'Banned word');
});

test('durations: parse and format', () => {
  assert.equal(parseDuration('10m'), 600_000);
  assert.equal(parseDuration('2H'), 7_200_000);
  assert.equal(parseDuration('1d'), 86_400_000);
  assert.equal(parseDuration('0m'), null);
  assert.equal(parseDuration('ten'), null);
  assert.equal(parseDuration(undefined), null);
  assert.equal(formatDuration(600_000), '10m');
  assert.equal(formatDuration(86_400_000), '1d');
  assert.equal(formatDuration(90_000), '90s');
});

test('warning store: add, list, clear and persist', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'modbot-')), 'data', 'warnings.json');
  const store = new WarningStore(path);
  assert.equal(store.add('g', 'u', { reason: 'spam', moderatorId: 'm' }), 1);
  assert.equal(store.add('g', 'u', { reason: 'rude', moderatorId: 'm' }), 2);
  assert.equal(store.list('g', 'other').length, 0);

  const reloaded = new WarningStore(path);
  assert.deepEqual(reloaded.list('g', 'u').map((w) => w.reason), ['spam', 'rude']);
  assert.equal(reloaded.clear('g', 'u'), 2);
  assert.equal(new WarningStore(path).list('g', 'u').length, 0);
});

test('automod: banned words see through common filter dodges', () => {
  const words = ['scam', 'free nitro'];
  assert.equal(findBannedWord('𝓼𝓬𝓪𝓶', words), 'scam', 'fancy font');
  assert.equal(findBannedWord('ｓｃａｍ alert', words), 'scam', 'full-width letters');
  assert.equal(findBannedWord('ѕсаm', words), 'scam', 'Cyrillic look-alikes');
  assert.equal(findBannedWord('5c@m', words), 'scam', 'leetspeak');
  assert.equal(findBannedWord('scaaaam', words), 'scam', 'stretched letters');
  assert.equal(findBannedWord('s c a m', words), 'scam', 'spaced out');
  assert.equal(findBannedWord('s.c.a.m', words), 'scam', 'dotted');
  assert.equal(findBannedWord('get FREE-N1TR0 now', words), 'free nitro', 'phrase with dash and leet');
  assert.equal(findBannedWord('scàm', words), 'scam', 'accents');
});

test('automod: banned words still avoid false positives', () => {
  assert.equal(findBannedWord('scampi is tasty', ['scam']), null, 'inside a longer word');
  assert.equal(findBannedWord('I passed my class', ['ass']), null, 'short word inside others');
  assert.equal(findBannedWord('a s s', ['ass']), null, 'short words are not matched spaced out');
  assert.equal(findBannedWord('the bus came', ['scam']), null, 'letters spread across words');
});
