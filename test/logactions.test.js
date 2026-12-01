import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupLogActions } from '../src/features/logactions.js';

function world({ modPerms = [PermissionFlags.BanMembers, PermissionFlags.ManageMessages] } = {}) {
  const handlers = new Map();
  const sent = [];
  const done = [];
  const role = (position) => ({ cache: new Map([['r', { position }]]) });
  const target = { id: 'bad', user: { username: 'bad' }, roles: role(1), bannable: true, kickable: true, moderatable: true, ban: async () => done.push('ban'), kick: async () => done.push('kick'), timeout: async () => done.push('timeout') };
  const mod = { id: 'mod', user: { username: 'Mod' }, roles: role(5), permissions: { has: (p) => modPerms.includes(p) } };
  const guild = { id: 'g', ownerId: 'owner', members: { me: {}, resolve: async (id) => (id === 'bad' ? target : mod) } };
  const removed = [];
  const client = {
    user: { id: 'bot' },
    on: (e, fn) => handlers.set(e, fn),
    guilds: new Map([['g', guild]]),
    channels: {
      send: async (id, p) => { sent.push(p); return null; },
      fetchMessage: async (ch, id) => ({ id, delete: async () => done.push(`delete ${id}`), removeReaction: async (e, u) => removed.push(e) }),
    },
  };
  const ctx = createContext({ client, config: { roles: { exempt: [] }, channels: {}, autoDelete: { actionNoticeSeconds: 0 } }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  setupLogActions(ctx);
  return { ctx, react: handlers.get('messageReactionAdd'), sent, done, removed };
}

test('log actions: reacting on a tracked card acts on the target', async () => {
  const w = world();
  const reacted = [];
  await w.ctx.attachActions({ id: 'log1', react: async (e) => reacted.push(e) }, { guildId: 'g', targetId: 'bad', channelId: 'c', messageId: 'm1' });
  assert.deepEqual(reacted, ['🗑️', '⏱️', '👢', '🔨']);

  await w.react({ emoji: { name: '🔨' }, userId: 'mod', messageId: 'log1', channelId: 'logs' });
  await w.react({ emoji: { name: '🗑' }, userId: 'mod', messageId: 'log1', channelId: 'logs' }); // no variation selector
  assert.deepEqual(w.done, ['ban', 'delete m1']);
});

test('log actions: no permission means no action, and the reaction is removed', async () => {
  const w = world({ modPerms: [] });
  await w.ctx.attachActions({ id: 'log1', react: async () => {} }, { guildId: 'g', targetId: 'bad' });
  await w.react({ emoji: { name: '👢' }, userId: 'mod', messageId: 'log1', channelId: 'logs' });
  assert.deepEqual(w.done, []);
  assert.deepEqual(w.removed, ['👢']);
  assert.match(w.sent[0], /don't have permission/);
});

test('log actions: cards without a message get no delete control; untracked cards are ignored', async () => {
  const w = world();
  const reacted = [];
  await w.ctx.attachActions({ id: 'log2', react: async (e) => reacted.push(e) }, { guildId: 'g', targetId: 'bad' });
  assert.ok(!reacted.includes('🗑️'));
  await w.react({ emoji: { name: '🔨' }, userId: 'mod', messageId: 'other', channelId: 'logs' });
  assert.deepEqual(w.done, []);
});

test('autoDelete removes the message after the delay and skips 0', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctx = createContext({ client: {}, config: { roles: { exempt: [] } }, dataDir: '.' });
  let deleted = 0;
  const msg = { id: 'x', delete: async () => { deleted++; } };
  ctx.autoDelete(msg, 0);
  ctx.autoDelete(msg, 10);
  t.mock.timers.tick(9_999);
  assert.equal(deleted, 0);
  t.mock.timers.tick(1);
  assert.equal(deleted, 1);
  assert.ok(ctx.botDeleted.has('x'), 'not logged as a user delete');
});

test('log actions: 🔨 still bans someone who already left; ⏱️ and 👢 explain why they cannot', async () => {
  const w = world();
  const bannedById = [];
  w.ctx.client.guilds.get('g').members.resolve = async (id) => (id === 'mod' ? { id: 'mod', user: { username: 'Mod' }, roles: { cache: new Map([['r', { position: 5 }]]) }, permissions: { has: () => true } } : null);
  w.ctx.client.guilds.get('g').ban = async (id, o) => bannedById.push([id, o.reason]);
  await w.ctx.attachActions({ id: 'log9', react: async () => {} }, { guildId: 'g', targetId: 'gone' });
  await w.react({ emoji: { name: '👢' }, userId: 'mod', messageId: 'log9', channelId: 'logs' });
  assert.match(w.sent.at(-1), /isn't in the server any more/);
  await w.react({ emoji: { name: '🔨' }, userId: 'mod', messageId: 'log9', channelId: 'logs' });
  assert.deepEqual(bannedById.map(([id]) => id), ['gone']);
  assert.match(w.sent.at(-1), /had already left/);
});
