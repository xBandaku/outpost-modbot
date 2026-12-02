// One test per bug fixed in the December 2026 bug hunt. Each fails on the code before the fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { JsonFile } from '../src/jsonfile.js';
import { isPrivateAddress, checkUrl } from '../src/rss.js';
import { setupRss, rssCard } from '../src/features/rss.js';
import { setupTags } from '../src/features/tags.js';
import { setupTempRoles } from '../src/features/temprole.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'modbot-fix14-'));
const G = '1577092611250847744';
const baseCtx = (client = { on() {}, user: { id: 'bot' }, guilds: new Map() }, dataDir = tmp()) =>
  createContext({ client, config: { prefix: '!', roles: { exempt: [], staff: [] }, channels: {} }, dataDir });

test('bug: "!ban 123… spam @Bob" banned Bob (first mention won over the typed ID); now the typed target wins', () => {
  const ctx = baseCtx();
  const msg = { mentions: [{ id: '99999' }] };
  assert.equal(ctx.targetId(msg, '12345678'), '12345678', 'raw ID typed first');
  assert.equal(ctx.targetId(msg, '<@!555555>'), '555555', 'mention typed first');
  assert.equal(ctx.targetId(msg, undefined), '99999', 'nothing typed: the mention (e.g. slash option)');
  assert.equal(ctx.targetId(msg, 'spam'), null, 'a word is not a target');
  assert.equal(ctx.targetId({ mentions: [] }, undefined), null);
});

test('bug: an auto-delete longer than ~24.8 days overflowed the timer and deleted replies at once', async () => {
  const ctx = baseCtx();
  let deleted = 0;
  ctx.autoDelete({ id: 'm', delete: async () => { deleted++; } }, 30 * 864e2); // 30 days
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(deleted, 0);
});

test('bug: [::ffff:127.0.0.1] (and other IPv4-in-IPv6 forms) slipped past the private-address filter', async () => {
  for (const ip of ['::ffff:7f00:1', '::ffff:a00:1', '::ffff:a9fe:a9fe', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '::7f00:1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  assert.equal(isPrivateAddress('::ffff:808:808'), false, '8.8.8.8 is public');
  assert.match(await checkUrl('http://[::ffff:127.0.0.1]:8080/'), /own network/);
  assert.match(await checkUrl('http://[::ffff:169.254.169.254]/'), /own network/);
});

test('ctx.isGone: only "not found" counts as gone; 5xx and timeouts do not', () => {
  const ctx = baseCtx();
  assert.equal(ctx.isGone({ statusCode: 404 }), true);
  assert.equal(ctx.isGone({ code: 'MESSAGE_NOT_FOUND' }), true);
  assert.equal(ctx.isGone(new Error('Unknown Channel')), true);
  assert.equal(ctx.isGone({ statusCode: 502 }), false);
  assert.equal(ctx.isGone(new Error('The operation was aborted due to timeout')), false);
});

test('bug: !mute checked Moderate Members (timeouts) instead of Manage Roles', async () => {
  const ctx = baseCtx();
  const role = (position) => ({ cache: new Map([['r', { position }]]) });
  const me = { id: 'bot', roles: role(5), permissions: { has: (f) => f === PermissionFlags.ManageRoles } };
  const guild = { id: G, ownerId: 'owner', members: { me } };
  const mod = { id: 'mod', roles: role(4) };
  const target = { id: 't', user: { username: 't' }, roles: role(1), moderatable: false };
  assert.equal(await ctx.canAct(guild, mod, target, 'roleManageable'), null, 'Manage Roles + higher role is enough');
  me.permissions.has = () => false;
  assert.match(await ctx.canAct(guild, mod, target, 'roleManageable'), /My role is too low/);
});

test('bug: an unreadable per-server data file was deleted or overwritten on the next save', () => {
  const dir = tmp();
  const part = join(dir, 'servers', G);
  mkdirSync(part, { recursive: true });
  writeFileSync(join(part, 'cases.json'), '{"cases": [ {"guildId": "15770'); // truncated
  const file = new JsonFile(join(dir, 'cases.json'), { cases: [], next: 1 });
  file.save();
  const kept = readdirSync(part).filter((n) => n.startsWith('cases.json.corrupt-'));
  assert.equal(kept.length, 1, 'the damaged file is kept for recovery');
});

test('bug: temp roles that ran out while the bot was offline were forgotten before login loaded the servers', async () => {
  const dataDir = tmp();
  writeFileSync(join(dataDir, 'temproles.json'), JSON.stringify({ items: [{ guildId: G, userId: '11111', roleId: 'r', until: 1, by: 'mod', ms: 1000 }] }));
  const client = { on() {}, user: { id: 'bot' }, guilds: new Map(), readyAt: null }; // not logged in yet
  const ctx = baseCtx(client, dataDir);
  setupTempRoles(ctx);
  await new Promise((r) => setTimeout(r, 20));
  const store = new JsonFile(join(dataDir, 'temproles.json'), { items: [] });
  assert.equal(store.data.items.length, 1, 'still remembered, to be taken back once the server is loaded');
});

test('bug: "!tag __proto__" reached Object.prototype (and "constructor" counted as an existing tag)', async () => {
  const ctx = baseCtx();
  ctx.hasPerm = () => true;
  setupTags(ctx);
  const out = [];
  const run = (args) => ctx.commands.get('tag').run({ guild: { id: G }, moderator: { id: 'mod' }, args, message: { author: { id: 'mod' }, content: `!tag ${args.join(' ')}`, reply: async (t) => out.push(t) } });
  await run(['__proto__']);
  assert.match(out.at(-1), /There's no tag \*\*__proto__\*\*/);
  assert.equal(Object.prototype.uses, undefined, 'prototype untouched');
  await run(['add', 'constructor', 'hello']);
  assert.match(out.at(-1), /Saved tag \*\*constructor\*\*/);
});

test('bug: a relative item link made the embed throw, so the feed stopped posting', () => {
  const card = rssCard({ url: 'https://blog.example/feed.xml', link: '/', title: 'Blog' }, { title: 'Post', link: '/posts/1' });
  const json = card.toJSON();
  assert.equal(json.url, 'https://blog.example/posts/1');
  assert.equal(json.author.url, 'https://blog.example/');
  assert.equal(rssCard({ url: 'https://x.example/f' }, { title: 'Bad', link: 'javascript:alert(1)' }).toJSON().url, undefined);
});

test('bug: feeds with more than 300 items forgot their newest IDs and reposted them every poll', async () => {
  const items = Array.from({ length: 400 }, (_, i) => `<item><guid>https://big.example/p/${400 - i}</guid><title>Item ${400 - i}</title></item>`).join('');
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Big</title><link>https://big.example/</link>${items}</channel></rss>`;
  const fetchFn = async () => new Response(xml, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
  const channels = new Map([['111', { id: '111', name: 'news' }]]);
  channels.find = (fn) => [...channels.values()].find(fn);
  const guild = { id: 'g1', name: 'Test', channels };
  const sent = [];
  const client = { on() {}, user: { id: 'bot' }, guilds: new Map([['g1', guild]]), channels: { send: async (id, body) => { sent.push(body); return { id: 'm' }; } } };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: {}, rss: {} }, dataDir: tmp() });
  ctx.withGuild = (g, fn) => fn();
  setupRss(ctx, { fetchFn, check: async () => null });
  await ctx.commands.get('rss').run({ guild, args: ['add', 'https://big.example/feed.xml', '<#111>'], message: { channelId: '111', author: { id: 'a' }, reply: async () => {} } });
  const afterAdd = sent.length;
  assert.equal(await ctx.rss.pollAll(), 0, 'first poll: nothing new');
  assert.equal(await ctx.rss.pollAll(), 0, 'second poll: still nothing new');
  assert.equal(sent.length, afterAdd);
});

