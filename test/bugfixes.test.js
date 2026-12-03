// One test per bug fixed in the 1.1 upgrade. Each fails on the code before the fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { formatRemaining } from '../src/automod.js';
import { backupDir, runBackup } from '../src/backup.js';
import { setupSchedule } from '../src/features/schedule.js';
import { setupFun } from '../src/features/fun.js';
import { setupModeration } from '../src/features/moderation.js';
import { setupVerification } from '../src/features/verification.js';
import { setupPolls } from '../src/features/poll.js';
import { setupTools } from '../src/features/tools.js';
import { setupSupport } from '../src/features/support.js';
import { setupSummary } from '../src/features/summary.js';
import { RecentRemovals } from '../src/removals.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'modbot-'));
const baseConfig = (extra = {}) => ({ prefix: '!', roles: { exempt: [], staff: [], muted: 'Muted', member: 'Member' }, channels: { modLog: 'logs', automodLog: 'automod-log' }, automod: { enabled: false, spam: { maxMessages: 5, perSeconds: 5, duplicateLimit: 3 }, linkScan: { enabled: false } }, warnings: {}, ...extra });
const mkGuild = (id, chans = []) => ({ id, name: id, ownerId: 'owner', channels: { get: (c) => chans.find((x) => x.id === c) ?? null, find: (fn) => chans.find(fn), values: () => chans.values() }, roles: { find: () => null, get: () => null }, members: { get: () => null, resolve: async () => null } });
function mkClient(guilds, extra = {}) {
  const handlers = new Map();
  const sent = [];
  const client = {
    handlers, sent,
    on: (e, fn) => handlers.set(e, [...(handlers.get(e) ?? []), fn]),
    user: { id: 'bot', username: 'Outpost Head Bot' },
    guilds: new Map(guilds.map((g) => [g.id, g])),
    users: { resolve: async () => null },
    channels: { send: async (id, p) => { sent.push({ id, p }); return { id: `m${sent.length}`, react: async () => {}, edit: async () => {}, delete: async () => {} }; }, resolve: async () => null, fetchMessage: async () => null, get: () => null, ...extra.channels },
    ...extra.client,
  };
  return client;
}
const reply = (bag) => async (t) => { bag.push(typeof t === 'string' ? t : t?.embeds?.[0]?.data?.title ?? t); return { id: 'r' }; };

test('bug: times left showed raw seconds ("604123s left"); now readable', () => {
  assert.equal(formatRemaining(604_123_000), '6d 23h');
  assert.equal(formatRemaining(2 * 3600e3 + 5 * 60e3 + 9e3), '2h 5m');
  assert.equal(formatRemaining(3_599_500), '1h');
  assert.equal(formatRemaining(45_000), '45s');
  assert.equal(formatRemaining(-5), '0s');
});

test('bug: !schedule could post into another server\'s channel, and !schedules/!unschedule showed/cancelled other servers\' items', async () => {
  const a = mkGuild('A', [{ id: '111111', name: 'hangout' }]);
  const b = mkGuild('B', [{ id: '222222', name: 'general' }]);
  const client = mkClient([a, b]);
  const ctx = createContext({ client, config: baseConfig(), dataDir: tmp() });
  setupSchedule(ctx);
  const run = (guild, content) => {
    const out = [];
    const args = content.split(/\s+/).slice(1);
    return ctx.commands.get(content.split(' ')[0]).run({ message: { content: `!${content}`, author: { id: 'u' }, reply: reply(out), channelId: 'x' }, guild, args }).then(() => out);
  };
  assert.match((await run(a, 'schedule in 2h <#222222> hi')).join(), /isn't in this server/);
  assert.match((await run(a, 'schedule in 2h <#111111> hello A')).join(), /Scheduled \*\*#1\*\*/);
  assert.match((await run(b, 'schedules')).join(), /Nothing is scheduled/, 'server B does not see A\'s item');
  assert.match((await run(b, 'unschedule 1')).join(), /No scheduled announcement/, 'server B cannot cancel A\'s item');
  assert.match((await run(a, 'schedules')).join(), /#1/);
});

function giveawayWorld(reactors) {
  const g = mkGuild('A', [{ id: 'c1', name: 'giveaways' }]);
  const edits = [];
  let msgGone = false;
  const msg = { id: 'gmsg', edit: async (p) => edits.push(p), fetchReactionUsersPage: async () => ({ users: reactors, hasMore: false }) };
  const client = mkClient([g], { channels: { fetchMessage: async () => (msgGone ? null : msg) } });
  const dataDir = tmp();
  const ctx = createContext({ client, config: baseConfig({ starboard: { enabled: false } }), dataDir });
  setupFun(ctx);
  return { ctx, client, g, dataDir, setGone: () => { msgGone = true; } };
}

test('bug: !greroll could pick the same winner again; now previous winners are left out', async () => {
  const w = giveawayWorld([{ id: 'u1' }, { id: 'u2' }]);
  const out = [];
  await w.ctx.commands.get('giveaway').run({ message: { channelId: 'c1', guildId: 'A', author: { id: 'host' }, id: 'cmd', delete: async () => {}, reply: reply(out) }, args: ['1h', '1', 'Key'] });
  const gid = w.client.sent[0] && 'm1';
  await w.ctx.commands.get('gend').run({ message: { reply: reply(out) }, guild: w.g, args: [gid] });
  const first = JSON.parse(readFileSync(join(w.dataDir, 'giveaways.json'), 'utf8')).giveaways[0].winnerIds[0];
  for (let i = 0; i < 5; i++) {
    await w.ctx.commands.get('greroll').run({ message: { reply: reply(out) }, guild: w.g, args: [gid] });
    const saved = JSON.parse(readFileSync(join(w.dataDir, 'giveaways.json'), 'utf8')).giveaways[0];
    if (i === 0) assert.notEqual(saved.winnerIds[0], first, 'reroll never repeats the first winner');
    if (i === 0) assert.equal(saved.winnerIds.length, 1);
  }
  const last = w.client.sent.at(-1).p;
  assert.match(String(last), /New winner|Nobody entered/);
});

test('bug: !gend/!greroll worked on another server\'s giveaway by message ID', async () => {
  const w = giveawayWorld([{ id: 'u1' }]);
  await w.ctx.commands.get('giveaway').run({ message: { channelId: 'c1', guildId: 'A', author: { id: 'host' }, id: 'cmd', delete: async () => {}, reply: async () => {} }, args: ['1h', '1', 'Key'] });
  const out = [];
  await w.ctx.commands.get('gend').run({ message: { reply: reply(out) }, guild: mkGuild('B'), args: ['m1'] });
  assert.match(out.join(), /No running giveaway/);
});

test('bug: a giveaway whose message was deleted was retried after every restart forever; now it is closed', async () => {
  const w = giveawayWorld([]);
  await w.ctx.commands.get('giveaway').run({ message: { channelId: 'c1', guildId: 'A', author: { id: 'host' }, id: 'cmd', delete: async () => {}, reply: async () => {} }, args: ['1h', '1', 'Key'] });
  w.setGone();
  await w.ctx.commands.get('gend').run({ message: { reply: async () => {} }, guild: w.g, args: ['m1'] });
  assert.equal(JSON.parse(readFileSync(join(w.dataDir, 'giveaways.json'), 'utf8')).giveaways[0].ended, true);
});

test('bug: two quick stars posted the same message to the starboard twice', async () => {
  const board = { id: 'sb', name: 'starboard' };
  const g = mkGuild('A', [board, { id: 'c1', name: 'hangout' }]);
  const client = mkClient([g]);
  client.channels.send = async (id, p) => { await new Promise((r) => setTimeout(r, 10)); client.sent.push({ id, p }); return { id: `s${client.sent.length}` }; };
  const ctx = createContext({ client, config: baseConfig({ starboard: { enabled: true, channel: 'starboard', emoji: '⭐', threshold: 3 } }), dataDir: tmp() });
  setupFun(ctx);
  // Like Outpost: the event's reaction.count is always 1; the real total is on the fetched message.
  const msg = () => ({ id: 'orig', channelId: 'c1', author: { id: 'u', username: 'u', bot: false }, content: 'nice', reactions: [{ emoji: { name: '⭐' }, count: 3 }] });
  client.channels.fetchMessage = async (ch, id) => (ch === 'sb' ? { id, edit: async () => {} } : msg());
  const ev = () => ({ emoji: { name: '⭐' }, messageId: 'orig', channelId: 'c1', reaction: { guildId: 'A', count: 1 } });
  const [h] = client.handlers.get('messageReactionAdd');
  await Promise.all([h(ev()), h(ev())]);
  assert.equal(client.sent.filter((s) => s.id === 'sb').length, 1, 'posted once; the second star edits it');
});

test('bug: the starboard never posted, because the reaction event always says count 1', async () => {
  const board = { id: 'sb', name: 'starboard' };
  const g = mkGuild('A', [board, { id: 'c1', name: 'hangout' }]);
  const client = mkClient([g]);
  client.channels.send = async (id, p) => { client.sent.push({ id, p }); return { id: `s${client.sent.length}` }; };
  const ctx = createContext({ client, config: baseConfig({ starboard: { enabled: true, channel: 'starboard', emoji: '⭐', threshold: 3 } }), dataDir: tmp() });
  setupFun(ctx);
  let stars = 2;
  client.channels.fetchMessage = async (ch, id) => (ch === 'sb' ? { id, edit: async () => {} } : { id: 'orig', channelId: 'c1', author: { id: 'u', username: 'u', bot: false }, content: 'nice', reactions: [{ emoji: { name: '⭐️' }, count: stars }] });
  const [h] = client.handlers.get('messageReactionAdd');
  await h({ emoji: { name: '⭐' }, messageId: 'orig', channelId: 'c1', reaction: { guildId: 'A', count: 1 } });
  assert.equal(client.sent.length, 0, '2 stars: below the threshold');
  stars = 3;
  await h({ emoji: { name: '⭐' }, messageId: 'orig', channelId: 'c1', reaction: { guildId: 'A', count: 1 } });
  assert.equal(client.sent.length, 1, '3 stars on the message: posted, even though the event said 1');
  assert.match(client.sent[0].p.content, /⭐ \*\*3\*\*/);
});

test('bug: a failed !purge left the "purging" flag set, hiding that channel\'s bulk deletes from the log', async () => {
  const g = mkGuild('A');
  const client = mkClient([g]);
  const ctx = createContext({ client, config: baseConfig(), dataDir: tmp() });
  ctx.removals = new RecentRemovals();
  setupModeration(ctx);
  const channel = { id: 'c9', bulkDelete: async () => { throw new Error('Missing permissions'); } };
  const realSetTimeout = globalThis.setTimeout;
  const timers = [];
  globalThis.setTimeout = (fn) => { timers.push(fn); return { unref() {} }; };
  try {
    await assert.rejects(ctx.commands.get('purge').run({ message: { id: 'p', channel, delete: async () => {}, reply: async () => {} }, guild: g, moderator: { id: 'mod', user: {} }, args: ['5'] }), /Missing permissions/);
  } finally { globalThis.setTimeout = realSetTimeout; }
  assert.equal(ctx.purging, 'c9');
  timers.forEach((fn) => fn());
  assert.equal(ctx.purging, null, 'flag is cleared even though the delete failed');
});

test('bug: a verify reaction without a server ID was applied to "the first server"; now the panel\'s own server', async () => {
  const chA = { id: 'vA', name: 'verify' };
  const chB = { id: 'vB', name: 'verify' };
  const a = mkGuild('A', [chA]);
  const b = mkGuild('B', [chB]);
  const resolved = [];
  for (const g of [a, b]) g.members.resolve = async () => { resolved.push(g.id); return null; };
  const client = mkClient([a, b], { channels: { fetchMessage: async () => ({ id: 'panel', react: async () => {}, removeReaction: async () => {} }), send: async () => ({ id: 'panel', react: async () => {} }) } });
  const ctx = createContext({ client, config: baseConfig({ verification: { enabled: true } }), dataDir: tmp() });
  setupVerification(ctx);
  b.roles.find = () => ({ id: 'mr', name: 'Member' });
  await ctx.commands.get('verifypanel').run({ message: { id: 'cmd', channelId: 'vB', delete: async () => {}, reply: async () => {} }, guild: b });
  for (const h of client.handlers.get('messageReactionAdd')) await h({ emoji: { name: '✅' }, userId: 'u5', messageId: 'panel', channelId: 'vB', reaction: {} });
  assert.deepEqual(resolved, ['B']);
});

test('bug: !endpoll <id> could end another server\'s poll', async () => {
  const a = mkGuild('A', [{ id: 'pollsA', name: 'polls' }]);
  const b = mkGuild('B', [{ id: 'pollsB', name: 'polls' }]);
  const client = mkClient([a, b]);
  const ctx = createContext({ client, config: baseConfig({ polls: { channel: 'polls', pingRole: null } }), dataDir: tmp() });
  setupPolls(ctx);
  await ctx.commands.get('poll').run({ message: { channelId: 'pollsA', id: 'c', reply: async () => {}, delete: async () => {} }, guild: a, moderator: { user: { username: 'mod' } }, args: ['Pizza?'] });
  const out = [];
  await ctx.commands.get('endpoll').run({ message: { reply: reply(out) }, guild: b, args: ['m1'] });
  assert.match(out.join(), /No running poll/);
});

test('bug: !lockdown <#channel> could lock a channel in another server', async () => {
  const a = mkGuild('A');
  const foreign = { id: '333333', guildId: 'B', permissionOverwrites: { cache: new Map(), edit: async () => { throw new Error('should not be called'); } } };
  const client = mkClient([a], { channels: { resolve: async () => foreign } });
  const ctx = createContext({ client, config: baseConfig(), dataDir: tmp() });
  setupTools(ctx, { configPath: join(tmp(), 'none.json') });
  const out = [];
  await ctx.commands.get('lockdown').run({ message: { channelId: 'here', guildId: 'A', reply: reply(out) }, guild: a, moderator: { id: 'm', user: {} }, args: ['<#333333>'] });
  assert.match(out.join(), /can't lock that channel/);
});

test('bug: two quick ticket reactions opened two tickets', async () => {
  const g = mkGuild('A', [{ id: 'logs', name: 'logs' }]);
  const created = [];
  const panelChannel = { threads: { create: async (o) => { await new Promise((r) => setTimeout(r, 10)); created.push(o); return { id: `t${created.length}`, members: { add: async () => {} } }; } } };
  const user = { id: '20000', username: 'member', bot: false, send: async () => {} };
  const client = mkClient([g], { channels: { resolve: async () => panelChannel, fetchMessage: async () => ({ removeReaction: async () => {} }) } });
  client.users.resolve = async () => user;
  const ctx = createContext({ client, config: baseConfig({ modmail: { enabled: true, channel: 'modmail' }, tickets: { enabled: true, categories: [{ emoji: '❓', name: 'Question' }] } }), dataDir: tmp() });
  setupSupport(ctx);
  await ctx.commands.get('ticketpanel').run({ message: { id: 'cmd', channelId: 'tickets', delete: async () => {} }, guild: g });
  const panelId = client.sent[0] ? 'm1' : null;
  const ev = { emoji: { name: '❓' }, userId: user.id, user, messageId: panelId, channelId: 'tickets', reaction: { guildId: 'A' } };
  await Promise.all(client.handlers.get('messageReactionAdd').flatMap((h) => [h(ev), h(ev)]));
  assert.equal(created.length, 1);
});

test('bug: a Windows backup path was glued onto the working folder on Linux; Docker restore text', () => {
  assert.equal(backupDir('C:\\Users\\x\\OneDrive\\Bot', { projectRoot: '/p' }), 'C:\\Users\\x\\OneDrive\\Bot');
  // A POSIX path only stays as-is on Linux/macOS; Windows has no such absolute path (use BACKUP_DIR there).
  if (process.platform !== 'win32') assert.equal(backupDir('/srv/backups/headbot', { projectRoot: '/p' }), '/srv/backups/headbot');
  const data = tmp();
  const dest = tmp();
  runBackup({ dataDir: data, destDir: dest, keep: 3 });
  const info = readFileSync(join(dest, readdirSync(dest)[0], 'BACKUP-INFO.txt'), 'utf8');
  assert.match(info, /Outpost Head Bot data backup/);
  assert.match(info, /\.\/stop\.sh/);
});

test('bug: stats counted in the last minute were lost on shutdown; now flushed by a shutdown hook', async () => {
  const dataDir = tmp();
  const ctx = createContext({ client: mkClient([]), config: baseConfig({ summary: { enabled: false } }), dataDir });
  setupSummary(ctx);
  ctx.stat('automod', 3);
  for (const fn of ctx.shutdownHooks) await fn();
  const saved = JSON.parse(readFileSync(join(dataDir, 'stats.json'), 'utf8'));
  assert.equal(Object.values(saved.days).reduce((n, d) => n + (d.automod ?? 0), 0), 3);
});

test('cancelling a repeating announcement during delivery stops future sends', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const guild = mkGuild('A', [{ id: '111111' }]);
  let sends = 0;
  let finish;
  const client = mkClient([guild], { channels: { send: () => {
    sends++;
    return new Promise((resolve) => { finish = resolve; });
  } } });
  const ctx = createContext({ client, config: baseConfig(), dataDir: tmp() });
  setupSchedule(ctx);
  const message = { content: '!schedule every 10m <#111111> hello', author: { id: 'u' }, reply: reply([]) };
  await ctx.commands.get('schedule').run({ guild, message, args: message.content.split(' ').slice(1) });
  t.mock.timers.tick(600000);
  assert.equal(sends, 1);
  await ctx.commands.get('unschedule').run({ guild, message, args: ['1'] });
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(600000);
  assert.equal(sends, 1);
});

async function startTimedGiveaway() {
  const w = giveawayWorld([{ id: 'winner' }]);
  const message = { channelId: 'c1', guildId: 'A', author: { id: 'host' }, id: 'cmd', delete: async () => {}, reply: async () => {} };
  await w.ctx.commands.get('giveaway').run({ message, args: ['1h', '1', 'Key'] });
  const end = () => w.ctx.commands.get('gend').run({ message, guild: w.g, args: ['m1'] });
  const announcements = () => w.client.sent.filter(({ p }) => typeof p === 'string' && p.includes('Congratulations'));
  return { ...w, end, announcements };
}

test('failed manual giveaway closure preserves automatic expiration', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const w = await startTimedGiveaway();
  const fetch = w.client.channels.fetchMessage;
  w.client.channels.fetchMessage = async () => { throw new Error('temporarily unavailable'); };
  await assert.rejects(w.end(), /temporarily unavailable/);
  w.client.channels.fetchMessage = fetch;
  t.mock.timers.tick(3600000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(w.announcements().length, 1);
});

test('simultaneous giveaway closures fetch and announce only once', async () => {
  const w = await startTimedGiveaway();
  const fetch = w.client.channels.fetchMessage;
  let draws = 0;
  w.client.channels.fetchMessage = (...args) => { draws++; return fetch(...args); };
  await Promise.all([w.end(), w.end()]);
  assert.equal(draws, 1);
  assert.equal(w.announcements().length, 1);
});

test('giveaway announcement retry keeps the original draw', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const w = await startTimedGiveaway();
  const msg = await w.client.channels.fetchMessage();
  let reads = 0;
  msg.fetchReactionUsersPage = async () => ({ users: [{ id: ++reads === 1 ? 'original' : 'late' }], hasMore: false });
  const send = w.client.channels.send;
  w.client.channels.send = async () => { throw new Error('unavailable'); };
  t.mock.timers.tick(3600000);
  await new Promise((resolve) => setImmediate(resolve));
  w.client.channels.send = send;
  t.mock.timers.tick(60000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 1);
  assert.equal(w.announcements().length, 1);
  assert.match(w.announcements()[0].p, /<@original>/);
  const [saved] = JSON.parse(readFileSync(join(w.dataDir, 'giveaways.json'))).giveaways;
  assert.deepEqual(saved.winnerIds, ['original']);
  assert.equal(saved.pendingAnnouncement, undefined);
});

test('exhausted reroll preserves the winner and tells the moderator', async () => {
  const w = await startTimedGiveaway();
  await w.end();
  const out = [];
  await w.ctx.commands.get('greroll').run({ guild: w.g, args: ['m1'], message: { reply: reply(out) } });
  assert.match(out[0], /no eligible replacement/i);
  assert.deepEqual(JSON.parse(readFileSync(join(w.dataDir, 'giveaways.json'))).giveaways[0].winnerIds, ['winner']);
  assert.equal(w.client.sent.length, 2);
});
