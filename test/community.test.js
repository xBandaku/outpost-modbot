import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { Settings } from '../src/settings.js';
import { parseBirthday, daysUntil, checkCount, setupCommunity } from '../src/features/community.js';
import { setupGaps } from '../src/features/botstatus.js';

test('parseBirthday reads month-day, "14 March" and "March 14th"; rejects impossible dates', () => {
  assert.equal(parseBirthday('03-14'), '03-14');
  assert.equal(parseBirthday('3/14'), '03-14');
  assert.equal(parseBirthday('14 March'), '03-14');
  assert.equal(parseBirthday('march 14th'), '03-14');
  assert.equal(parseBirthday('Feb 29'), '02-29');
  assert.equal(parseBirthday('02-30'), null);
  assert.equal(parseBirthday('13-01'), null);
  assert.equal(parseBirthday('soon'), null);
});

test('daysUntil wraps to next year and treats Feb 29 as Feb 28 in other years', () => {
  assert.equal(daysUntil('12-01', new Date(2026, 11, 1)), 0);
  assert.equal(daysUntil('12-02', new Date(2026, 11, 1)), 1);
  assert.equal(daysUntil('11-30', new Date(2026, 11, 1)), 364);
  assert.equal(daysUntil('02-29', new Date(2027, 1, 1)), 27, '2027 has no Feb 29: Feb 28');
});

test('counting: next number only, nobody twice in a row', () => {
  const s = { count: 4, lastUserId: 'a' };
  assert.deepEqual(checkCount('5', s, 'b'), { ok: true, number: 5 });
  assert.equal(checkCount('5', s, 'a').ok, false, 'same person twice');
  assert.match(checkCount('6', s, 'b').why, /next number is \*\*5\*\*/);
  assert.equal(checkCount('five', s, 'b').number, null);
});

function world(overrides = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'modbot-community-'));
  const sent = [];
  const roleAdds = [];
  const roleRemoves = [];
  const roles = new Map([['r1', { id: 'r1', name: 'Birthday' }], ['r2', { id: 'r2', name: 'Regular' }]]);
  roles.find = (fn) => [...roles.values()].find(fn);
  const channels = new Map([['c-gen', { id: 'c-gen', name: 'general' }], ['c-count', { id: 'c-count', name: 'counting' }]]);
  channels.find = (fn) => [...channels.values()].find(fn);
  const member = (id) => ({ id, roles: { has: () => false, add: async (r) => roleAdds.push([id, r]), remove: async (r) => roleRemoves.push([id, r]) } });
  const guild = { id: 'g1', name: 'Test', roles, channels, members: { resolve: async (id) => member(id) } };
  const client = { on() {}, guilds: new Map([['g1', guild]]), channels: { send: async (id, body) => { sent.push([id, body]); return { id: `m${sent.length}` }; } } };
  const defaults = { prefix: '!', roles: { exempt: [] }, channels: {}, leveling: { enabled: true, rewards: [] }, ...overrides };
  const settings = new Settings(defaults, join(dataDir, 'settings.json'));
  const config = settings.proxy();
  const ctx = createContext({ client, config, dataDir });
  ctx.settings = settings;
  ctx.withGuild = (g, fn) => settings.run(typeof g === 'string' ? g : g.id, fn);
  ctx.autoDelete = () => {};
  setupCommunity(ctx, { now: () => new Date(2026, 2, 14, 10).getTime() });
  const replies = [];
  const run = (name, args, authorId = 'u1') => settings.run('g1', () => ctx.commands.get(name).run({ message: { author: { id: authorId }, channelId: 'c-gen', reply: async (t) => replies.push(t) }, guild, args }));
  return { ctx, guild, sent, replies, run, roleAdds, roleRemoves, settings };
}

test('birthdays: saved per server, announced once on the day with a 24h role', async () => {
  const w = world();
  await w.run('birthday', ['14', 'March']);
  assert.match(w.replies[0], /Saved: \*\*Mar 14\*\*\. That's today/);
  const day = new Date(2026, 2, 14, 10).getTime();
  assert.equal(await w.ctx.birthdayTick(day), 1);
  assert.equal(w.sent[0][0], 'c-gen');
  assert.match(w.sent[0][1], /Happy birthday <@u1>/);
  assert.deepEqual(w.roleAdds, [['u1', 'r1']]);
  assert.equal(await w.ctx.birthdayTick(day + 60e3), 0, 'once a year');
  await w.ctx.birthdayTick(day + 864e5 + 1);
  assert.deepEqual(w.roleRemoves, [['u1', 'r1']], 'role taken back after 24 hours');
  await w.run('birthday', ['remove']);
  assert.match(w.replies.at(-1), /removed/);
});

test('counting channel: right numbers count, wrong ones are deleted with a reason', async () => {
  const w = world();
  const deleted = [];
  const msg = (content, author) => ({ guildId: 'g1', channelId: 'c-count', content, author: { id: author }, guild: w.guild, delete: async () => deleted.push(content), react: async () => {} });
  await w.settings.run('g1', () => w.ctx.onCount(msg('1', 'a')));
  await w.settings.run('g1', () => w.ctx.onCount(msg('2', 'a'))); // same person
  await w.settings.run('g1', () => w.ctx.onCount(msg('2', 'b')));
  await w.settings.run('g1', () => w.ctx.onCount(msg('4', 'a'))); // skipped 3
  assert.deepEqual(deleted, ['2', '4']);
  assert.match(w.sent.map((s) => s[1]).join('\n'), /let someone else[\s\S]*next number is \*\*3\*\*/);
  await w.run('counting', []);
  assert.match(w.replies.at(-1), /count .* is \*\*2\*\* \(next: \*\*3\*\*\)/);
});

test('!stars totals starboard stars per author this month; !levelreward adds and removes per server', async () => {
  const w = world();
  w.ctx.onStar({ guildId: 'g1', authorId: 'a', messageId: 'm1', count: 3 });
  w.ctx.onStar({ guildId: 'g1', authorId: 'a', messageId: 'm1', count: 5 }); // same message, more stars
  w.ctx.onStar({ guildId: 'g1', authorId: 'b', messageId: 'm2', count: 4 });
  await w.run('stars', []);
  const card = w.replies.at(-1).embeds[0].toJSON?.() ?? w.replies.at(-1).embeds[0];
  assert.match(JSON.stringify(card), /🥇 <@a> · \*\*5\*\* stars on 1 post[\s\S]*🥈 <@b> · \*\*4\*\*/);

  await w.run('levelreward', ['10', 'Regular']);
  assert.deepEqual(w.settings.for('g1').leveling.rewards, [{ level: 10, role: 'Regular' }]);
  await w.run('levelreward', ['10', 'Nope']);
  assert.match(w.replies.at(-1), /can't find a role called \*\*Nope\*\*/);
  await w.run('levelreward', ['remove', '10']);
  assert.deepEqual(w.settings.for('g1').leveling.rewards, []);
});

test('setupGaps lists switched-on features that are missing a key, channel or role', () => {
  const w = world({ ai: { enabled: true }, dashboard: { enabled: true }, freeGames: { enabled: true }, leveling: { enabled: true, rewards: [{ level: 5, role: 'Ghost' }] } });
  const gaps = w.settings.run('g1', () => setupGaps(w.ctx, w.guild, {}));
  const text = gaps.join('\n');
  assert.match(text, /AI moderation/);
  assert.match(text, /DASHBOARD_CLIENT_SECRET/);
  assert.match(text, /#free-games/);
  assert.match(text, /level 5: there's no role called \*\*Ghost\*\*/);
  assert.equal(w.settings.run('g1', () => setupGaps(w.ctx, w.guild, { ANTHROPIC_API_KEY: 'k', DASHBOARD_CLIENT_SECRET: 's' })).some((g) => /AI moderation|DASHBOARD/.test(g)), false);
});

test('sticky: set posts the note; chat re-posts it once things go quiet, deleting the old copy', async () => {
  const w = world();
  const deletedNotes = [];
  w.ctx.client.channels.fetchMessage = async (_c, id) => ({ id, delete: async () => deletedNotes.push(id) });
  const msg = { author: { id: 'mod' }, channelId: 'c-gen', content: '!sticky Read the rules first', reply: async (t) => w.replies.push(t) };
  await w.settings.run('g1', () => w.ctx.commands.get('sticky').run({ message: msg, guild: w.guild, args: ['Read', 'the', 'rules', 'first'] }));
  assert.match(JSON.stringify(w.sent.at(-1)[1]), /Read the rules first/);
  const first = `m${w.sent.length}`;
  assert.equal(w.ctx.onStickyMessage({ guildId: 'g1', channelId: 'c-gen', author: { id: 'x' } }, 5), true);
  assert.equal(w.ctx.onStickyMessage({ guildId: 'g1', channelId: 'c-gen', author: { id: 'y' } }, 5), true, 'a second message just pushes the timer back');
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(deletedNotes, [first], 'old copy removed once');
  assert.equal(w.sent.filter((s) => /Read the rules/.test(JSON.stringify(s[1]))).length, 2, 'posted once more, not twice');
  assert.equal(w.ctx.onStickyMessage({ guildId: 'g1', channelId: 'other', author: { id: 'x' } }), false);
});

test('report evidence: the reported person\'s recent messages in that channel, newest last', async () => {
  const { setupReport } = await import('../src/features/report.js');
  const w = world();
  setupReport(w.ctx);
  const msgs = [['10', 'u9', 'hi'], ['11', 'u2', 'not them'], ['12', 'u9', 'buy cheap  stuff\nnow'], ['13', 'u9', 'reported one']]
    .map(([id, author, content]) => ({ id, author: { id: author }, content, createdAt: new Date(2026, 0, 1, 12) }));
  w.guild.channels.get('c-gen').messages = { fetch: async () => new Map(msgs.map((m) => [m.id, m])) };
  const lines = await w.ctx.reportEvidence(w.guild, 'c-gen', 'u9', '13');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /<t:\d+:t> hi$/);
  assert.match(lines[1], /buy cheap stuff now$/);
  assert.deepEqual(await w.ctx.reportEvidence({ channels: { get: () => ({ messages: { fetch: async () => { throw new Error('no access'); } } }) } }, 'c', 'u9'), [], 'no access: no evidence, no crash');
});

test('commands typed in #counting run normally instead of being deleted as a wrong number', async () => {
  const w = world();
  w.ctx.isCommand = (t) => t.startsWith('!');
  const deleted = [];
  const r = await w.settings.run('g1', () => w.ctx.onCount({ guildId: 'g1', channelId: 'c-count', content: '!counting', author: { id: 'a' }, guild: w.guild, delete: async () => deleted.push(1) }));
  assert.equal(r, false);
  assert.deepEqual(deleted, []);
});
