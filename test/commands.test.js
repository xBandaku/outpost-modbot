import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseInvocation, suggest, CLIENT_SLASH } from '../src/commands.js';
import { createContext } from '../src/context.js';

const names = new Set(['help', 'warn', 'rank', 'freegames', 'purge', 'poll', 'kick', 'ban']);
const has = (n) => names.has(n);

test('"!name args" is a command; "/name args" only for real bot commands the app does not handle itself', () => {
  assert.deepEqual(parseInvocation('!warn @a spam', { has }), { name: 'warn', args: ['@a', 'spam'], prefix: '!', via: 'prefix' });
  assert.deepEqual(parseInvocation('/Rank', { has }), { name: 'rank', args: [], prefix: '/', via: 'slash' });
  assert.equal(parseInvocation('/kick @a', { has }), null, "the Outpost app runs /kick itself");
  assert.equal(parseInvocation('/shrug', { has }), null);
  assert.equal(parseInvocation('/home/user/file.txt', { has }), null, 'paths are just text');
  assert.equal(parseInvocation('/rank', { has, slash: false }), null, 'slash can be turned off');
  assert.equal(parseInvocation('hello', { has }), null);
  assert.equal(parseInvocation('?rank', { prefix: '?', has }).name, 'rank', 'custom prefix');
  assert.ok(['kick', 'ban', 'nick', 'me'].every((n) => CLIENT_SLASH.has(n)));
});

test('did-you-mean suggestions: typos and prefixes, nothing for unrelated words', () => {
  assert.deepEqual(suggest('wanr', [...names]), ['warn']);
  assert.deepEqual(suggest('freegame', [...names]), ['freegames']);
  assert.deepEqual(suggest('pol', [...names]), ['poll']);
  assert.deepEqual(suggest('banana', [...names]), []);
  assert.deepEqual(suggest('', [...names]), []);
});

test('ctx.isCommand covers both forms, so XP, ticket relays and appeals skip "/rank" too', () => {
  const config = { prefix: '!', roles: { exempt: [] }, channels: {} };
  const ctx = createContext({ client: { on() {}, guilds: new Map() }, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-c-')) });
  ctx.command({ name: 'rank', run() {} });
  assert.equal(ctx.isCommand('!anything'), true);
  assert.equal(ctx.isCommand('/rank'), true);
  assert.equal(ctx.isCommand('/shrug hi'), false);
  assert.equal(ctx.isCommand('hello'), false);
  assert.equal(ctx.parseCommand('/rank').via, 'slash');
  config.slashCommands = false;
  assert.equal(ctx.isCommand('/rank'), false);
});
