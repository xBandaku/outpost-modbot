import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupAppeals } from '../src/features/appeals.js';

function world({ banned = true } = {}) {
  const handlers = new Map();
  const sent = [];
  const dms = [];
  const unbanned = [];
  const modmailCalls = [];
  const user = { id: 'u1', username: 'spammer', bot: false, displayAvatarURL: () => null, send: async (t) => dms.push(t) };
  const modmail = { id: 'mm', name: 'modmail', threads: { create: async () => ({ id: 'appeal1' }) } };
  const logs = { id: 'logs', name: 'logs' };
  const guild = {
    id: 'g', name: 'Test Server',
    channels: { find: (fn) => [modmail, logs].find(fn) },
    roles: { find: () => ({ id: 'modrole', name: 'Moderator' }) },
    fetchBan: async () => { if (!banned) throw new Error('Unknown Ban'); return { reason: 'spam' }; },
    unban: async (id) => unbanned.push(id),
  };
  const client = {
    on: (e, fn) => handlers.set(e, [...(handlers.get(e) ?? []), fn]),
    user: { id: 'bot' },
    guilds: new Map([['g', guild]]),
    users: { resolve: async () => user },
    channels: {
      send: async (id, payload) => { sent.push({ id, payload }); return { id: `m${sent.length}` }; },
      resolve: async () => ({ id: 'appeal1', name: '⚖️ spammer', setLocked: async () => {}, setArchived: async () => {}, messages: { fetch: async () => new Map() } }),
    },
  };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'logs' }, modmail: { channel: 'modmail' }, appeals: { cooldownDays: 30 } }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  ctx.onDirectMessage = async (m) => modmailCalls.push(m.content); // the modmail handler appeals wraps
  setupAppeals(ctx);
  const replies = [];
  const dm = (content) => ctx.onDirectMessage({ author: user, content, react: async () => {}, reply: async (t) => replies.push(t) });
  return { ctx, guild, sent, dms, unbanned, modmailCalls, replies, dm, handlers };
}

const mod = { id: 'mod', user: { username: 'Mod' } };
const inThread = (out = []) => ({ channelId: 'appeal1', reply: async (t) => out.push(t) });

test('appeals: a banned user\'s DM opens an appeal thread; follow-ups go into it', async () => {
  const w = world();
  await w.dm('I was hacked, sorry');
  assert.equal(w.sent[0].id, 'appeal1');
  assert.match(w.sent[0].payload.embeds[0].data?.description ?? w.sent[0].payload.embeds[0].description, /I was hacked/);
  assert.match(w.replies[0], /appeal has been sent/);
  await w.dm('more context');
  assert.equal(w.sent.filter((s) => s.id === 'appeal1').length, 2);
  assert.deepEqual(w.modmailCalls, [], 'never reaches modmail');
});

test('appeals: DMs from people who are not banned go to modmail', async () => {
  const w = world({ banned: false });
  await w.dm('hello staff');
  assert.deepEqual(w.modmailCalls, ['hello staff']);
  assert.equal(w.sent.length, 0);
});

test('appeals: !accept unbans and tells them', async () => {
  const w = world();
  await w.dm('please');
  await w.ctx.commands.get('accept').run({ message: inThread(), guild: w.guild, moderator: mod, args: ['second chance'] });
  assert.deepEqual(w.unbanned, ['u1']);
  assert.match(w.dms.at(-1), /accepted.*second chance/s);
  assert.ok(w.sent.some((s) => s.payload?.files?.length), 'transcript saved');
});

test('appeals: !deny starts a cooldown before the next appeal', async () => {
  const w = world();
  await w.dm('please');
  await w.ctx.commands.get('deny').run({ message: inThread(), guild: w.guild, moderator: mod, args: ['no'] });
  assert.deepEqual(w.unbanned, []);
  assert.match(w.dms.at(-1), /refused/);
  const before = w.sent.length;
  await w.dm('please again');
  assert.match(w.replies.at(-1), /appeal again in 30 day/);
  assert.equal(w.sent.length, before, 'no new thread');
});

test('appeals: commands are ban-permission only and refuse outside appeal threads', async () => {
  const w = world();
  assert.equal(w.ctx.commands.get('accept').perm, PermissionFlags.BanMembers);
  const out = [];
  await w.ctx.commands.get('accept').run({ message: { channelId: 'random', reply: async (t) => out.push(t) }, guild: w.guild, moderator: mod, args: [] });
  assert.match(out[0], /only works inside a ban appeal/);
});

test('appeals: staff get one reminder when an appeal waits too long; a staff reply restarts the clock', async () => {
  const w = world();
  await w.dm('please');
  const opened = Date.now();
  assert.equal(await w.ctx.appeals.remindTick(opened + 47 * 36e5), 0, 'not yet');
  assert.equal(await w.ctx.appeals.remindTick(opened + 49 * 36e5), 1);
  const reminder = w.sent.at(-1);
  assert.equal(reminder.id, 'appeal1');
  assert.match(reminder.payload, /<@&modrole> ⏰ This ban appeal from <@u1> has waited \*\*49 hours\*\*/);
  assert.equal(await w.ctx.appeals.remindTick(opened + 60 * 36e5), 0, 'only once per wait');
  assert.equal(w.ctx.appeals.openFor('g', opened + 49 * 36e5)[0].userId, 'u1');
  for (const fn of w.handlers.get('messageCreate') ?? []) await fn({ guildId: 'g', channelId: 'appeal1', content: 'we are looking', author: { id: 'mod', bot: false }, react: async () => {} });
  assert.ok(w.ctx.appeals.openFor('g')[0].waitingHours < 1, 'staff reply resets the wait');
});
