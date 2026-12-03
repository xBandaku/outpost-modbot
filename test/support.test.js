import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupSupport } from '../src/features/support.js';

// A tiny fake of the parts of Outpost the modmail flow touches.
function fakeWorld() {
  const sent = [];
  const dms = [];
  const handlers = new Map();
  const member = { id: 'u1', username: 'newbie', bot: false, displayAvatarURL: () => null, send: async (t) => dms.push(t) };
  const modmailChannel = {
    id: 'mm', name: 'modmail',
    threads: { create: async (opts) => ({ id: 'thread1', ...opts }) },
  };
  const guild = {
    id: 'g', name: 'Test Server', ownerId: 'owner',
    channels: { find: (fn) => [modmailChannel].find(fn), get: () => modmailChannel },
    roles: { find: () => ({ id: 'modrole', name: 'Moderator' }) },
    members: { resolve: async () => ({ id: 'u1' }), get: () => null },
  };
  const client = {
    on: (e, fn) => handlers.set(e, [...(handlers.get(e) ?? []), fn]),
    user: { id: 'bot', username: 'Outpost_Guard' },
    guilds: new Map([['g', guild]]),
    channels: { send: async (id, payload) => { sent.push({ id, payload }); return { id: `m${sent.length}` }; }, resolve: async () => ({
      id: 'thread1', name: '📬 newbie', setLocked: async () => {}, setArchived: async () => {},
      messages: { fetch: async () => new Map([
        ['2', { id: '2', author: { username: 'Mod' }, content: 'Thanks, we are looking into it.', embeds: [] }],
        ['1', { id: '1', author: { username: 'Outpost_Guard', bot: true }, content: '', embeds: [{ title: '💬 Member', description: 'help please' }] }],
      ]) },
    }) },
    users: { resolve: async () => member },
  };
  return { sent, dms, handlers, member, guild, client };
}

test('modmail: a DM opens a staff thread, staff replies are relayed, // notes stay internal, !close ends it', async () => {
  const w = fakeWorld();
  const config = { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'logs' }, modmail: { enabled: true, channel: 'modmail', pingRole: 'Moderator' }, tickets: { enabled: true } };
  const ctx = createContext({ client: w.client, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  setupSupport(ctx);

  // 1) Member DMs the bot.
  const replies = [];
  await ctx.onDirectMessage({ author: w.member, content: 'someone is harassing me', attachments: new Map(), react: async () => {}, reply: async (t) => replies.push(t) });
  assert.equal(w.sent[0].id, 'thread1', 'intro card posted in the new thread');
  assert.equal(w.sent[0].payload.content, '<@&modrole>', 'staff pinged');
  assert.match(w.sent[1].payload.embeds[0].toJSON().description, /someone is harassing me/);
  assert.match(replies[0], /sent to the \*\*Test Server\*\* staff team/);

  // 2) A second DM goes to the same thread, without a new intro.
  await ctx.onDirectMessage({ author: w.member, content: 'they keep DMing me', attachments: new Map(), react: async () => {}, reply: async (t) => replies.push(t) });
  assert.equal(w.sent.length, 3);
  assert.equal(replies.length, 1, 'no second "sent to staff" notice');

  // 3) Staff reply in the thread is relayed; a // note is not.
  const onMessage = w.handlers.get('messageCreate')[0];
  const staffMsg = (content) => ({ guildId: 'g', channelId: 'thread1', content, author: { bot: false }, react: async () => {}, reply: async () => {} });
  await onMessage(staffMsg('Thanks, we are looking into it.'));
  await onMessage(staffMsg('// check their history first'));
  assert.deepEqual(w.dms, ['**Test Server staff:** Thanks, we are looking into it.']);

  // 4) !close tells the member and frees them to open a new conversation.
  const out = [];
  await ctx.commands.get('close').run({ message: { channelId: 'thread1', reply: async (t) => out.push(t) }, guild: w.guild, moderator: { id: 'mod', user: { username: 'Mod' } }, args: ['sorted'] });
  assert.match(w.dms.at(-1), /was closed\. \(sorted\)/);
  const closeNote = w.sent.find((s) => s.id === 'thread1' && typeof s.payload === 'string');
  assert.match(closeNote.payload, /Closed by <@mod>: sorted/);
  const transcript = w.sent.find((s) => s.payload?.files?.length);
  assert.equal(transcript.id, 'mm', 'transcript goes to #modmail');
  const text = transcript.payload.files[0].data.toString('utf8');
  assert.ok(text.indexOf('help please') < text.indexOf('looking into it'), 'oldest message first');
  assert.match(text, /Closed by: Mod \(mod\) \(sorted\)/);
  await ctx.onDirectMessage({ author: w.member, content: 'one more thing', attachments: new Map(), react: async () => {}, reply: async (t) => replies.push(t) });
  assert.equal(replies.length, 2, 'after closing, a new DM starts a fresh thread');
});

test('support: commands are registered with staff-only permissions', () => {
  const w = fakeWorld();
  const ctx = createContext({ client: w.client, config: { prefix: '!', roles: { exempt: [] }, channels: {} }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  setupSupport(ctx);
  assert.equal(ctx.commands.get('close').perm, PermissionFlags.ModerateMembers);
  assert.equal(ctx.commands.get('ticketpanel').perm, PermissionFlags.ManageGuild);
});

test('modmail never goes quiet: a DM that matches no server, or a server with modmail off, gets a reply', async () => {
  const w = fakeWorld();
  const other = { ...w.guild, id: 'g2', name: 'Other', members: { resolve: async () => null } };
  w.guild.members.resolve = async () => null; // not a member anywhere
  w.client.guilds.set('g2', other);
  const config = { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'logs' }, modmail: { enabled: true, channel: 'modmail' } };
  const ctx = createContext({ client: w.client, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  ctx.withGuild = (_g, fn) => fn();
  setupSupport(ctx);
  const replies = [];
  await ctx.onDirectMessage({ author: w.member, content: 'hello?', react: async () => {}, reply: async (t) => replies.push(t) });
  assert.match(replies[0], /couldn't find a server we share/);
  assert.equal(w.sent.length, 0);
});

test('modmail closure can retry a thread lookup failure', async () => {
  const w = fakeWorld();
  const config = { prefix: '!', roles: { exempt: [] }, channels: {}, modmail: { enabled: true, channel: 'modmail' } };
  const ctx = createContext({ client: w.client, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  setupSupport(ctx);
  await ctx.onDirectMessage({ author: w.member, content: 'Help', attachments: new Map(), react: async () => {}, reply: async () => {} });
  const resolve = w.client.channels.resolve;
  w.client.channels.resolve = async () => { throw new Error('lookup unavailable'); };
  const close = () => ctx.closeSupportThread(w.guild, 'thread1', { id: 'mod' }, 'Resolved');
  await assert.rejects(close(), /lookup unavailable/);
  assert.equal(w.dms.length, 0);
  w.client.channels.resolve = resolve;
  assert.equal(await close(), true);
  assert.equal(w.dms.length, 1);
  assert.equal(w.sent.filter((s) => s.payload?.files).length, 1);
});
