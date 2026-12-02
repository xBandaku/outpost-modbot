import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { Settings } from '../src/settings.js';
import { setupDebug } from '../src/features/debug.js';

function world() {
  const dataDir = mkdtempSync(join(tmpdir(), 'modbot-debug-'));
  const channels = new Map([['55555', { id: '55555', name: 'Voice Logs', type: 0, parentId: null }]]);
  channels.find = (fn) => [...channels.values()].find(fn);
  const guild = { id: '11111', name: 'Test', ownerId: '99999', memberCount: 6, channels, roles: { find: () => null, get: () => null }, members: { me: null, fetchMe: async () => null } };
  const sent = [];
  const client = { on() {}, user: { id: 'bot', username: 'Bot' }, guilds: new Map([['11111', guild]]), channels: { send: async (id, b) => { sent.push([id, b]); return { id: 'm' }; } } };
  const defaults = { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'logs' }, botOwners: ['12345'], logging: { routes: { voice: 'Voice Logs' } } };
  const settings = new Settings(defaults, join(dataDir, 'settings.json'));
  const ctx = createContext({ client, config: settings.proxy(), dataDir });
  ctx.settings = settings;
  setupDebug(ctx);
  const replies = [];
  const run = (args) => settings.run('11111', () => ctx.commands.get('debug').run({ message: { author: { id: '12345' }, channelId: '55555', reply: async (t) => replies.push(t) }, guild, args }));
  return { ctx, replies, run, sent };
}

test('!debug is owner-only and lists its tools', async () => {
  const w = world();
  assert.equal(w.ctx.commands.get('debug').perm, 'owner');
  await w.run([]);
  assert.match(w.replies[0], /Debug \(bot owners only\)[\s\S]*!debug config <path>[\s\S]*!debug log <category>/);
});

test('!debug config shows the effective value; channel resolves names with spaces; log posts a test card to the route', async () => {
  const w = world();
  await w.run(['config', 'logging.routes']);
  assert.match(w.replies.at(-1), /logging\.routes\*\* \(default\)[\s\S]*"voice": "Voice Logs"/);
  await w.run(['channel', 'voice', 'logs']);
  assert.match(w.replies.at(-1), /"id": "55555"/);
  await w.run(['log', 'voice']);
  assert.equal(w.sent[0][0], '55555', 'posted in Voice Logs');
  assert.match(w.replies.at(-1), /test \*\*voice\*\* card to #Voice Logs/);
  await w.run(['log', 'nonsense']);
  assert.match(w.replies.at(-1), /Pick one:/);
});
