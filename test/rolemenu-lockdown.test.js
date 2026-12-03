import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags as P } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupReactionRoles, parseEmoji, sameEmoji } from '../src/features/roles.js';
import { setupTools } from '../src/features/tools.js';

const G = '1577092611250847744';

test('parseEmoji: unicode and custom emoji; words are rejected', () => {
  assert.deepEqual(parseEmoji('🎮'), { name: '🎮', display: '🎮' });
  assert.deepEqual(parseEmoji('<:pog:12345>'), { id: '12345', name: 'pog', display: '<:pog:12345>' });
  assert.equal(parseEmoji('Gamer'), null);
  assert.equal(sameEmoji({ name: '❤️' }, { name: '❤' }), true, 'variation selector ignored');
  assert.equal(sameEmoji({ id: '1', name: 'a' }, { id: '2', name: 'a' }), false);
});

function roleWorld() {
  const sent = [];
  const edits = [];
  const reacts = [];
  const removedReactions = [];
  const roles = [
    { id: 'red', name: 'Red', position: 2, permissions: 0n },
    { id: 'blue', name: 'Blue', position: 2, permissions: 0n },
    { id: 'mod', name: 'Mod', position: 3, permissions: P.BanMembers },
  ];
  const have = new Set();
  const member = { id: '11111', user: { id: '11111', bot: false, username: 'm' }, roles: { has: (id) => have.has(id), add: async (id) => have.add(id), remove: async (id) => have.delete(id) } };
  const guild = {
    id: G, ownerId: 'owner',
    roles: { get: (id) => roles.find((r) => r.id === id), find: (fn) => roles.find(fn) },
    members: { resolve: async () => member, me: { id: 'bot', roles: { cache: new Map([['t', { position: 5 }]]) } } },
  };
  const msg = { edit: async (b) => edits.push(b), react: async (e) => reacts.push(e), removeReaction: async (e, u) => removedReactions.push([e, u]) };
  const client = { on() {}, user: { id: 'bot' }, guilds: new Map([[G, guild]]), channels: { send: async (id, b) => { sent.push([id, b]); return { id: 'menu-msg' }; }, fetchMessage: async () => msg } };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'logs' } }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-rm-')) });
  ctx.highestPosition = (m) => Math.max(0, ...[...(m?.roles?.cache?.values?.() ?? [])].map((r) => r.position));
  setupReactionRoles(ctx);
  const replies = [];
  const owner = { id: 'owner', roles: { cache: new Map() } };
  const run = (args) => ctx.commands.get('rolemenu').run({ message: { author: { id: 'owner' }, channelId: 'c1', reply: async (t) => replies.push(t) }, guild, args, moderator: owner });
  return { ctx, sent, edits, reacts, removedReactions, have, replies, run };
}

test('custom role menu: build it in chat; dangerous roles refused; reactions give and take roles', async () => {
  const w = roleWorld();
  await w.run(['new', 'Pick', 'a', 'colour']);
  assert.match(w.replies.at(-1), /Role menu \*\*#1\*\* posted/);
  await w.run(['add', '1', '🔴', 'Red']);
  await w.run(['add', '1', '🔵', 'Blue']);
  assert.deepEqual(w.reacts, ['🔴', '🔵']);
  assert.match(JSON.stringify(w.edits.at(-1)), /🔴 {2}<@&red>[\s\S]*🔵 {2}<@&blue>/);
  await w.run(['add', '1', '🛡️', 'Mod']);
  assert.match(w.replies.at(-1), /moderation or admin powers/);
  await w.run(['add', '1', '🔴', 'Blue']);
  assert.match(w.replies.at(-1), /already used/);

  const react = (emoji, add) => w.ctx.roleMenuToggle({ messageId: 'menu-msg', userId: '11111', emoji: { name: emoji }, reaction: { guildId: G } }, add);
  await react('🔴', true);
  assert.ok(w.have.has('red'));
  await react('🔴', false);
  assert.ok(!w.have.has('red'), 'removing the reaction drops the role');
});

test('custom role menu: "pick one" swaps roles and removes the other reaction', async () => {
  const w = roleWorld();
  await w.run(['new', 'Colours']);
  await w.run(['add', '1', '🔴', 'Red']);
  await w.run(['add', '1', '🔵', 'Blue']);
  await w.run(['unique', '1', 'on']);
  const react = (emoji) => w.ctx.roleMenuToggle({ messageId: 'menu-msg', userId: '11111', emoji: { name: emoji }, reaction: { guildId: G } }, true);
  await react('🔴');
  await react('🔵');
  assert.deepEqual([...w.have], ['blue'], 'red was swapped for blue');
  assert.deepEqual(w.removedReactions.at(-1), ['🔴', '11111']);
});

test('dashboard role menu links an existing message without editing or deleting it', async () => {
  const w = roleWorld();
  const guild = w.ctx.client.guilds.get(G);
  guild.members.me.permissions = { has: () => true };
  const original = { id: 'existing', author: { id: 'owner' }, react: async (emoji) => w.reacts.push(emoji) };
  w.ctx.client.channels.fetchMessage = async () => original;
  const args = { guild, moderator: { id: 'owner' }, channelId: 'c1', messageId: original.id, title: 'Colors', unique: false };
  await assert.rejects(w.ctx.publishRoleMenu({ ...args, pairs: [{ emoji: '🔴', roleId: 'mod' }] }), /moderation or admin powers/);
  const menu = await w.ctx.publishRoleMenu({ ...args, pairs: [{ emoji: '🔴', roleId: 'red' }] });
  assert.deepEqual(w.reacts, ['🔴']);
  assert.equal(menu.linked, true);
  await assert.rejects(w.ctx.publishRoleMenu({ ...args, pairs: [{ emoji: '🔵', roleId: 'blue' }] }), /already has a role menu/);
  await w.ctx.roleMenuToggle({ messageId: original.id, userId: '11111', emoji: { name: '🔴' }, reaction: { guildId: G } }, true);
  assert.ok(w.have.has('red'));
  original.delete = async () => assert.fail('Linked messages must survive menu removal');
  await w.run(['delete', String(menu.number)]);
  assert.equal(Object.keys(w.ctx.roleMenus()).length, 0);
});

test('lockdown all: locks only public text channels, skips logs and hidden ones; unlock all restores them', async () => {
  const mkChannel = (id, name, type, everyone) => {
    const cache = new Map(everyone ? [[G, { allow: { bitfield: 0n }, deny: { bitfield: everyone } }]] : []);
    return { id, name, type, permissionOverwrites: { cache, edit: async (target, o) => cache.set(target, { allow: { bitfield: o.allow ?? 0n }, deny: { bitfield: o.deny ?? 0n } }), delete: async (target) => cache.delete(target) } };
  };
  const channels = new Map([
    ['c1', mkChannel('c1', 'general', 0)],
    ['c2', mkChannel('c2', 'memes', 0)],
    ['c3', mkChannel('c3', 'Moderation Logs', 0)],
    ['c4', mkChannel('c4', 'staff', 0, P.ViewChannel)],
    ['c5', mkChannel('c5', 'Voice', 2)],
  ]);
  channels.find = (fn) => [...channels.values()].find(fn);
  const guild = { id: G, channels, roles: { find: () => null } };
  const sent = [];
  const client = { on() {}, guilds: new Map([[G, guild]]), channels: { send: async (id, b) => { sent.push([id, b]); return { id: 'x' }; }, resolve: async (id) => channels.get(id) } };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [], staff: [] }, channels: { modLog: 'Moderation Logs', automodLog: 'automod' } }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-ld-')) });
  ctx.log = async () => null;
  setupTools(ctx, { configPath: join(tmpdir(), 'nope.json') });
  assert.deepEqual(ctx.publicChannels(guild).map((c) => c.id), ['c1', 'c2']);
  const replies = [];
  const mod = { id: 'mod', user: { id: 'mod' } };
  await ctx.commands.get('lockdown').run({ message: { channelId: 'c3', reply: async (t) => replies.push(t) }, guild, args: ['all', 'raid'], moderator: mod });
  assert.match(replies.at(-1), /locked 2 channels/);
  assert.ok((channels.get('c1').permissionOverwrites.cache.get(G).deny.bitfield & P.SendMessages) !== 0n, 'general is locked');
  assert.equal(channels.get('c4').permissionOverwrites.cache.get(G).deny.bitfield, P.ViewChannel, 'the hidden staff channel is untouched');
  await ctx.commands.get('unlock').run({ message: { channelId: 'c3', reply: async (t) => replies.push(t) }, guild, args: ['all'], moderator: mod });
  assert.match(replies.at(-1), /Unlocked 2 channels/);
  assert.equal(channels.get('c1').permissionOverwrites.cache.get(G), undefined, 'no override before, none after');
});
