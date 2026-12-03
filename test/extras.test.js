import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags as P } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupSuggestions, voteCounts } from '../src/features/suggestions.js';
import { setupTags, defuse } from '../src/features/tags.js';
import { setupTempRoles, findRole } from '../src/features/temprole.js';

const G = '1577092611250847744';

function world({ dataDir = mkdtempSync(join(tmpdir(), 'modbot-extras-')), now = () => Date.now() } = {}) {
  const sent = [];
  const edits = [];
  const dms = [];
  const roleOps = [];
  const channels = [{ id: 'sg', name: 'suggestions', type: 0 }, { id: 'gen', name: 'general', type: 0 }];
  const roles = [{ id: 'r-low', name: 'Event Winner', position: 2 }, { id: 'r-high', name: 'Admin', position: 9 }];
  const memberRoles = new Set();
  const member = { id: '11111', user: { id: '11111', username: 'u1' }, roles: { has: (id) => memberRoles.has(id), add: async (id) => { memberRoles.add(id); roleOps.push(['add', id]); }, remove: async (id) => { memberRoles.delete(id); roleOps.push(['remove', id]); }, cache: new Map() } };
  const guild = {
    id: G, name: 'Test', ownerId: 'owner',
    channels: { find: (fn) => channels.find(fn), get: (id) => channels.find((c) => c.id === id) },
    roles: { find: (fn) => roles.find(fn), get: (id) => roles.find((r) => r.id === id) },
    members: { resolve: async (id) => (id === '11111' ? member : null), me: { id: 'bot', roles: { cache: new Map([['top', { id: 'top', position: 5 }]]) } } },
  };
  member.guild = guild;
  member.permissions = { has: () => false };
  const client = {
    on() {}, user: { id: 'bot' }, guilds: new Map([[G, guild]]),
    channels: {
      send: async (id, body) => { sent.push([id, body]); return { id: `m${sent.length}`, react: async () => {} }; },
      fetchMessage: async (_ch, id) => ({ id, reactions: [{ emoji: { name: '👍' }, count: 5, me: true }, { emoji: { name: '👎' }, count: 2, me: true }], edit: async (b) => edits.push(b) }),
    },
    users: { resolve: async (id) => ({ id, send: async (t) => dms.push([id, t]) }) },
  };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'logs' } }, dataDir });
  ctx.withGuild = (_g, fn) => fn();
  ctx.log = async () => null;
  ctx.highestPosition = (m) => Math.max(0, ...[...(m?.roles?.cache?.values?.() ?? [])].map((r) => r.position));
  const replies = [];
  const perms = new Set();
  const mod = { id: 'mod', permissions: { has: (b) => perms.has(b) }, roles: { cache: new Map([['m', { id: 'm', position: 4 }]]) } };
  const run = (name, args, content) => ctx.commands.get(name).run({ message: { author: { id: 'u1' }, member, channelId: 'gen', content: content ?? `!${name} ${args.join(' ')}`, reply: async (t) => replies.push(t) }, guild, args, moderator: mod });
  return { ctx, sent, edits, dms, roleOps, replies, run, perms, memberRoles, dataDir, now };
}
const text = (r) => (typeof r === 'string' ? r : JSON.stringify(r));

test('suggestions: posted as numbered cards; staff approve updates the card with votes and DMs the author', async () => {
  const w = world();
  setupSuggestions(w.ctx);
  await w.run('suggest', ['Add', 'a', 'music', 'channel']);
  assert.equal(w.sent[0][0], 'sg');
  assert.match(text(w.sent[0][1]), /Suggestion #1/);
  assert.match(text(w.sent[0][1]), /Add a music channel/);
  assert.match(w.replies[0], /suggestion #1/);
  await w.run('suggest', ['too', 'soon', 'again']);
  assert.match(w.replies.at(-1), /suggest again in/, 'cooldown');
  await w.run('suggestion', ['approve', '1', 'Coming', 'this', 'week']);
  assert.match(text(w.edits[0]), /Approved[\s\S]*👍 4 · 👎 1[\s\S]*Coming this week/, "the bot's own reactions are not votes");
  assert.match(w.dms[0][1], /suggestion #1 in \*\*Test\*\* is now \*\*Approved\*\*/);
  assert.deepEqual(voteCounts({ reactions: [{ emoji: { name: '👍️' }, count: 3, me: false }] }), { up: 3, down: 0 });
});

test('tags: staff add/edit/remove, anyone posts them, mentions are defused', async () => {
  const w = world();
  setupTags(w.ctx);
  await w.run('tag', ['add', 'voice', 'Be', 'nice'], '!tag add voice Be nice\nin voice @everyone');
  assert.match(w.replies.at(-1), /permission/, 'needs Manage messages');
  w.perms.add(P.ManageMessages);
  await w.run('tag', ['add', 'voice', 'Be', 'nice'], '!tag add voice Be nice\nin voice @everyone');
  assert.match(w.replies.at(-1), /Saved tag \*\*voice\*\*/);
  await w.run('tag', ['voice']);
  assert.equal(w.replies.at(-1), 'Be nice\nin voice @​everyone', 'line breaks kept, @everyone defused');
  await w.run('tag', ['voic']);
  assert.match(w.replies.at(-1), /Did you mean `voice`/);
  await w.run('tags', []);
  assert.match(text(w.replies.at(-1)), /`voice` · 1 use/);
  await w.run('tag', ['remove', 'voice']);
  assert.match(w.replies.at(-1), /Removed/);
  assert.equal(defuse('<@&123> @here'), '<@&​123> @​here');
});

test('temprole: gives the role, refuses roles above the bot, takes it back on time and after a restart', async () => {
  let t = Date.parse('2026-12-02T12:00:00Z');
  const w = world({ now: () => t });
  setupTempRoles(w.ctx, { now: () => t });
  assert.equal(findRole({ roles: { find: (fn) => [{ name: 'Event Winner' }].find(fn) } }, '@event winner').name, 'Event Winner');
  await w.run('temprole', ['<@11111>', 'Admin', '1h']);
  assert.match(w.replies.at(-1), /at or above my highest role/);
  await w.run('temprole', ['<@11111>', 'Event', 'Winner', '2h']);
  assert.match(w.replies.at(-1), /has \*\*Event Winner\*\* for \*\*2h\*\*/);
  assert.deepEqual(w.roleOps, [['add', 'r-low']]);

  // Restart after the time is up: the role is taken back straight away.
  t += 3 * 3600e3;
  const restarted = world({ dataDir: w.dataDir, now: () => t });
  restarted.memberRoles.add('r-low');
  setupTempRoles(restarted.ctx, { now: () => t });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(restarted.roleOps, [['remove', 'r-low']]);
  await restarted.run('temproles', []);
  assert.match(restarted.replies.at(-1), /No temporary roles/);
});

test('temporary role removal retries a transient failure', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = world();
  setupTempRoles(w.ctx);
  await w.run('temprole', ['<@11111>', 'Event', 'Winner', '2h']);
  const member = await w.ctx.client.guilds.get(G).members.resolve('11111');
  const remove = member.roles.remove;
  member.roles.remove = async () => { throw new Error('service unavailable'); };
  await w.run('temprole', ['remove', '<@11111>', 'Event', 'Winner']);
  assert.match(w.replies.at(-1), /pending/i);
  assert.ok(w.memberRoles.has('r-low'));
  member.roles.remove = remove;
  t.mock.timers.tick(30000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(!w.memberRoles.has('r-low'));
});
