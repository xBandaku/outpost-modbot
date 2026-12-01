import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags as P } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupRouter } from '../src/router.js';

function world({ staff = false, config: extra = {} } = {}) {
  const config = { prefix: '!', roles: { exempt: [] }, channels: {}, autoDelete: {}, ...extra };
  const sentElsewhere = [];
  const client = { on() {}, user: { id: 'bot' }, guilds: new Map(), channels: { send: async (id, t) => { sentElsewhere.push(t); return { id: 'x' }; } } };
  const ctx = createContext({ client, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-r-')) });
  ctx.onUserMessage = async () => false;
  const ran = [];
  ctx.command({ name: 'rank', usage: 'rank [@user]', description: 'your level', run: async ({ args }) => ran.push(['rank', args]) });
  ctx.command({ name: 'warn', usage: 'warn @user reason', description: 'warn someone', perm: P.ModerateMembers, run: async () => ran.push(['warn']) });
  ctx.command({ name: 'freegames', usage: 'freegames', description: 'free games', run: async () => ran.push(['freegames']) });
  const router = setupRouter(ctx);
  const member = { id: 'u', permissions: { has: (p) => staff } };
  const guild = { id: 'g', members: { resolve: async () => member } };
  const replies = [];
  const send = (content) => router.onMessage({ id: 'm', content, guildId: 'g', channelId: 'c', author: { id: 'u', bot: false }, guild, member, reply: async (t) => { replies.push(t); return { id: 'r', delete: async () => {} }; } });
  return { send, ran, replies, sentElsewhere, ctx };
}

test('"/rank" runs the bot command like "!rank"; the app\'s own /kick and plain text are ignored', async () => {
  const w = world();
  await w.send('/rank @a');
  await w.send('!rank');
  await w.send('/kick @a');
  await w.send('just chatting /rank');
  assert.deepEqual(w.ran, [['rank', ['@a']], ['rank', []]]);
  assert.equal(w.replies.length, 0);
});

test('a mistyped command gets "did you mean" with only commands you can use; short junk stays silent', async () => {
  const w = world();
  await w.send('!frregames');
  assert.match(w.replies[0], /Did you mean `!freegames`\?/);
  await w.send('!wanr');
  assert.equal(w.replies.length, 1, 'warn is staff-only, so not suggested to a member');
  await w.send('!!!');
  await w.send('!lo');
  assert.equal(w.replies.length, 1);
  const staff = world({ staff: true });
  await staff.send('!wanr');
  assert.match(staff.replies[0], /`!warn`/);
  const off = world({ config: { commandSuggestions: false } });
  await off.send('!frregames');
  assert.equal(off.replies.length, 0);
});

test('!help <command> explains one command, including the permission and /form', async () => {
  const w = world({ staff: true });
  await w.send('!help warn');
  assert.match(w.replies[0], /\*\*!warn @user reason\*\*\nWarn someone\.\nAlso works as `\/warn @user reason`\.\n🔒 Needs the \*\*Moderate Members\*\* permission\./);
  await w.send('/help rnak');
  assert.match(w.replies[1], /no `!rnak` command\. Did you mean `!rank`\?/);
  await w.send('!help');
  assert.match(w.replies[2], /!help <command>` shows details[\s\S]*work with `\/`/);
});

test('permission check still applies to the /form', async () => {
  const w = world();
  await w.send('/warn @a spam');
  assert.deepEqual(w.ran, []);
  assert.match(w.replies[0], /don't have permission/);
});
