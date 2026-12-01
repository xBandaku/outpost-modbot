import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChannelType } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupVoice, fill } from '../src/features/voice.js';

const G = '1577092611250847744';

function world() {
  const channels = new Map([['hub', { id: 'hub', name: '➕ Create a room', type: ChannelType.GuildVoice, parentId: 'cat' }]]);
  channels.find = (fn) => [...channels.values()].find(fn);
  const created = [];
  const deleted = [];
  const moved = [];
  const edits = [];
  let n = 0;
  const guild = {
    id: G, name: 'Test', memberCount: 42, onlineCount: 7, channels,
    members: { resolve: async (id) => ({ id, user: { username: `user${id}` }, move: async (c) => moved.push([id, c]) }), me: { id: 'bot' } },
    createChannel: async (opts) => {
      const ch = { id: `new${++n}`, ...opts, delete: async () => { deleted.push(ch.id); channels.delete(ch.id); }, edit: async (e) => { edits.push([ch.id, e]); Object.assign(ch, e); } };
      channels.set(ch.id, ch);
      created.push(ch);
      return ch;
    },
  };
  const client = { on() {}, user: { id: 'bot' }, guilds: new Map([[G, guild]]) };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: {} }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-voice-')) });
  ctx.withGuild = (_g, fn) => fn();
  setupVoice(ctx, { graceMs: 0 });
  const replies = [];
  const run = (name, args, authorId = 'u1') => ctx.commands.get(name).run({ message: { author: { id: authorId }, reply: async (t) => replies.push(t) }, guild, args });
  return { ctx, guild, created, deleted, moved, edits, replies, run };
}

test('fill() fills placeholders and keeps names within 100 characters', () => {
  assert.equal(fill('👥 Members: {members}', { members: 42 }), '👥 Members: 42');
  assert.equal(fill('{user}', { user: 'x'.repeat(150) }).length, 100);
});

test('temp rooms: joining the hub makes a room and moves you in; it is deleted when the last person leaves', async () => {
  const w = world();
  const room = await w.ctx.onVoice({ guild_id: G, user_id: 'u1', channel_id: 'hub' });
  assert.equal(room.name, "useru1's room");
  assert.equal(room.parentId, 'cat', 'next to the hub');
  assert.deepEqual(w.moved, [['u1', room.id]]);
  await w.ctx.onVoice({ guild_id: G, user_id: 'u2', channel_id: room.id }); // a friend joins
  await w.run('room', ['name', 'Chill', 'zone']);
  assert.equal(room.name, 'Chill zone');
  await w.run('room', ['name', 'Mine'], 'u2');
  assert.match(w.replies.at(-1), /need to be in your own temporary room/, 'only the owner');
  await w.ctx.onVoice({ guild_id: G, user_id: 'u1', channel_id: null }); // owner leaves, friend still there
  assert.deepEqual(w.deleted, []);
  await w.ctx.onVoice({ guild_id: G, user_id: 'u2', channel_id: null });
  assert.deepEqual(w.deleted, [room.id]);
});

test('stats channels: setup makes a locked category with counts; refresh renames only when a number changed', async () => {
  const w = world();
  await w.run('statchannels', ['setup']);
  const names = w.created.map((c) => c.name);
  assert.deepEqual(names, ['📊 Server Stats', '👥 Members: 42', '🟢 Online: 7']);
  assert.deepEqual(w.created[1].permissionOverwrites[0].deny.length, 1, '@everyone denied Connect');
  assert.equal(await w.ctx.refreshStats(w.guild), 0, 'nothing changed');
  w.guild.memberCount = 43;
  assert.equal(await w.ctx.refreshStats(w.guild), 1);
  assert.equal(w.created[1].name, '👥 Members: 43');
  await w.run('statchannels', ['remove']);
  assert.equal(w.deleted.length, 3);
});
