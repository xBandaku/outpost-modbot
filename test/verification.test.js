import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { setupVerification } from '../src/features/verification.js';

// Snowflake for an account created at `msAgo` (Fluxer/Discord epoch 2015-01-01).
const idFrom = (msAgo) => String((BigInt(Date.now() - msAgo) - 1420070400000n) << 22n);

function world(verification) {
  const handlers = new Map();
  const added = [];
  const logs = [];
  const dms = [];
  const memberRole = { id: 'memberRole', name: 'Member' };
  const logChannel = { id: 'logs', name: 'logs' };
  const makeMember = (id) => ({ id, user: { username: 'x', send: async (t) => dms.push(t) }, roles: { cache: new Map(), add: async (r) => added.push(r) } });
  const guild = {
    id: 'g', name: 'Test Server',
    roles: { find: (fn) => [memberRole].find(fn) },
    channels: { find: (fn) => [logChannel].find(fn) },
    members: { resolve: async (id) => makeMember(id) },
  };
  const client = {
    user: { id: 'bot' },
    on: (e, fn) => handlers.set(e, fn),
    guilds: new Map([['g', guild]]),
    channels: {
      send: async (id, p) => { if (id === 'logs') logs.push(p.embeds[0].data?.title ?? p.embeds[0].title); return { id: 'panel1', react: async () => {} }; },
      fetchMessage: async () => ({ removeReaction: async () => {} }),
    },
  };
  const ctx = createContext({ client, config: { roles: { exempt: [], member: 'Member' }, channels: { modLog: 'logs' }, verification }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  setupVerification(ctx);
  return { ctx, guild, react: handlers.get('messageReactionAdd'), added, logs, dms };
}

async function postPanel(w) {
  await w.ctx.commands.get('verifypanel').run({ message: { id: 'cmd', channelId: 'verify', delete: async () => {} }, guild: w.guild });
}

test('verification: reacting on the panel gives the Member role', async () => {
  const w = world({ enabled: true });
  await postPanel(w);
  await w.react({ emoji: { name: '✅' }, userId: idFrom(400 * 864e5), messageId: 'panel1', channelId: 'verify', reaction: { guildId: 'g' } });
  assert.deepEqual(w.added, ['memberRole']);
  assert.equal(w.logs.length, 1);
});

test('verification: too-new accounts are refused and told why', async () => {
  const w = world({ enabled: true, minAccountAgeDays: 7 });
  await postPanel(w);
  await w.react({ emoji: { name: '✅' }, userId: idFrom(864e5), messageId: 'panel1', channelId: 'verify', reaction: { guildId: 'g' } });
  assert.deepEqual(w.added, []);
  assert.match(w.dms[0], /too new/);
});

test('verification: off, wrong emoji, or another message does nothing', async () => {
  const off = world({ enabled: false });
  await postPanel(off);
  await off.react({ emoji: { name: '✅' }, userId: idFrom(400 * 864e5), messageId: 'panel1', channelId: 'verify', reaction: { guildId: 'g' } });
  const on = world({ enabled: true });
  await postPanel(on);
  await on.react({ emoji: { name: '❌' }, userId: '1', messageId: 'panel1', channelId: 'verify', reaction: { guildId: 'g' } });
  await on.react({ emoji: { name: '✅' }, userId: '1', messageId: 'other', channelId: 'verify', reaction: { guildId: 'g' } });
  assert.deepEqual([...off.added, ...on.added], []);
});

test('verification: a welcome DM is sent after verifying, with channel links filled in', async () => {
  const w = world({ enabled: true, welcomeDM: { message: 'Welcome to **{server}**, {user}! See {#logs} and {#nope}.' } });
  await postPanel(w);
  await w.react({ emoji: { name: '✅' }, userId: idFrom(400 * 864e5), messageId: 'panel1', channelId: 'verify', reaction: { guildId: 'g' } });
  assert.equal(w.dms.length, 1);
  assert.match(w.dms[0], /Welcome to \*\*Test Server\*\*, x!/);
  assert.match(w.dms[0], /\[#logs\]\(https:\/\/outpost\.unknowngamer\.dev\/channels\/g\/logs\)/);
  assert.match(w.dms[0], / #nope\./, 'missing channels stay as plain text');
});

test('verification: with the welcome DM turned off, verifying still works and no DM is sent', async () => {
  const off = world({ enabled: true, welcomeDM: { enabled: false, message: 'hi' } });
  await postPanel(off);
  await off.react({ emoji: { name: '✅' }, userId: idFrom(400 * 864e5), messageId: 'panel1', channelId: 'verify', reaction: { guildId: 'g' } });
  assert.deepEqual(off.added, ['memberRole']);
  assert.equal(off.dms.length, 0);
});

test('verification: reacting ✅ twice only sends the welcome DM once', async () => {
  const w = world({ enabled: true, welcomeDM: { message: 'hi {user}' } });
  await postPanel(w);
  const id = idFrom(400 * 864e5);
  await w.react({ emoji: { name: '✅' }, userId: id, messageId: 'panel1', channelId: 'verify', reaction: { guildId: 'g' } });
  await w.react({ emoji: { name: '✅' }, userId: id, messageId: 'panel1', channelId: 'verify', reaction: { guildId: 'g' } });
  assert.equal(w.dms.length, 1);
});

test('verification: {#slug} in the welcome DM matches a pretty channel name', () => {
  const w = world({ enabled: true });
  const list = [
    { id: 'rules1', name: '📜 Rules', type: 0 },
    { id: 'hang1', name: '🛋️ Hangout', type: 0 },
    { id: 'tick1', name: '🎫 Tickets', type: 0 },
  ];
  w.guild.channels = { find: (fn) => list.find(fn), get: (id) => list.find((c) => c.id === id) };
  const text = w.ctx.fillWelcome('Read {#rules}, say hi in {#hangout}, or open {#tickets}. Missing: {#get-roles}.', w.guild, { user: { username: 'x' } });
  assert.match(text, /\[#📜 Rules\]\(https:\/\/outpost\.unknowngamer\.dev\/channels\/g\/rules1\)/);
  assert.match(text, /\[#🛋️ Hangout\]\(https:\/\/outpost\.unknowngamer\.dev\/channels\/g\/hang1\)/);
  assert.match(text, /\[#🎫 Tickets\]\(https:\/\/outpost\.unknowngamer\.dev\/channels\/g\/tick1\)/);
  assert.match(text, / #get-roles\./, 'missing channels stay as plain text');
});
