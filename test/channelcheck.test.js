import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Events } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { Settings } from '../src/settings.js';
import { setupChannelCheck, scanChannelSettings } from '../src/features/channelcheck.js';
import { setupTools } from '../src/features/tools.js';
import { setupProtection } from '../src/features/protection.js';
import { setupGaps } from '../src/features/botstatus.js';

const G = '1577092611250847744';
const tmp = () => join(mkdtempSync(join(tmpdir(), 'modbot-cc-')), 'settings.json');

function world(channelList, defaults = {}) {
  const channels = new Map(channelList.map((c) => [c.id, c]));
  channels.find = (fn) => [...channels.values()].find(fn);
  const guild = { id: G, name: 'G', channels, roles: { find: () => null } };
  const s = new Settings({ prefix: '!', roles: { exempt: [], staff: [] }, channels: { modLog: 'logs', automodLog: 'automod-log' }, ...defaults }, tmp());
  const sent = [];
  const client = { on() {}, guilds: new Map([[G, guild]]), user: { id: 'bot' }, channels: { send: async (id, b) => { sent.push([id, b]); return { id: 'x' }; }, resolve: async (id) => channels.get(id) } };
  const ctx = createContext({ client, config: s.proxy(), dataDir: mkdtempSync(join(tmpdir(), 'modbot-cc-')) });
  ctx.settings = s;
  ctx.withGuild = (g, fn) => s.run(typeof g === 'string' ? g : g.id, fn);
  const replies = [];
  const message = { author: { id: 'u' }, channelId: 'c0', reply: async (t) => replies.push(t) };
  return { ctx, guild, s, replies, message, sent };
}

test('scan: a name matching one channel is fixable, two is ambiguous, none is missing, a gone ID is stale', () => {
  const w = world([{ id: '10001', name: 'logs', type: 0 }, { id: '10002', name: 'Twin', type: 0 }, { id: '10003', name: 'twin', type: 0 }, { id: '10004', name: 'Voice', type: 2 }],
    { welcome: { channel: 'twin' }, modmail: { channel: '99999' }, starboard: { channel: 'voice' } });
  const scan = scanChannelSettings(w.ctx, w.guild);
  assert.deepEqual(scan.fixable.find((f) => f.key === 'modlog'), { key: 'modlog', from: ['logs'], to: '10001' });
  assert.equal(scan.ambiguous.find((a) => a.key === 'welcome').count, 2);
  assert.ok(scan.stale.some((s) => s.key === 'modmail' && s.value === '99999'));
  assert.ok(scan.missing.some((m) => m.key === 'starboard'), 'a voice channel is not a postable match');
  assert.ok(!scan.missing.some((m) => m.key === 'modlog'));
});

test('!fixchannels previews first, and only `apply` stores the IDs', async () => {
  const w = world([{ id: '10001', name: 'logs', type: 0 }]);
  setupChannelCheck(w.ctx);
  const run = (args) => w.ctx.commands.get('fixchannels').run({ message: w.message, guild: w.guild, args });
  await run([]);
  assert.match(w.replies.at(-1), /Nothing changed yet/);
  assert.equal(w.s.for(G).channels.modLog, 'logs', 'preview changes nothing');
  await run(['apply']);
  assert.match(w.replies.at(-1), /Switched/);
  assert.equal(w.s.for(G).channels.modLog, '10001');
  await run([]);
  assert.doesNotMatch(w.replies.at(-1), /modlog.*→/, 'nothing left to convert');
});

test('setup gaps report a deleted channel and a shared name', () => {
  const w = world([{ id: '10002', name: 'Twin', type: 0 }, { id: '10003', name: 'twin', type: 0 }], { welcome: { channel: 'twin' }, modmail: { channel: '99999' } });
  const gaps = setupGaps(w.ctx, w.guild, {});
  assert.ok(gaps.some((g) => /`modmail` points at a channel that was deleted/.test(g)));
  assert.ok(gaps.some((g) => /`welcome`.*"twin".*2 channels share/.test(g)));
});

test('!lockdown test lists what would lock and the log channels it keeps open, and locks nothing', async () => {
  const mk = (id, name, type) => ({ id, name, type, permissionOverwrites: { cache: new Map(), edit: async () => { throw new Error('must not edit'); } } });
  const w = world([mk('10001', 'general', 0), mk('10002', 'Mod Logs', 0)], { channels: { modLog: '10002' } });
  setupTools(w.ctx, { configPath: join(tmpdir(), 'nope.json') });
  for (const args of [['test'], ['all', 'preview']]) {
    await w.ctx.commands.get('lockdown').run({ message: w.message, guild: w.guild, args, moderator: { id: 'm', user: { id: 'm' } } });
    assert.match(w.replies.at(-1), /Lockdown test/);
    assert.match(w.replies.at(-1), /would lock \*\*1\*\* channel: <#10001>/, 'the log channel (stored as an ID) is not in the list');
    assert.match(w.replies.at(-1), /Left open for staff logs: <#10002>/);
  }
});

test('!honeypot test reports the trap channel and action without posting or deleting', async () => {
  const w = world([{ id: '10001', name: 'trap', type: 0 }], { honeypot: { enabled: true, channel: '10001', action: 'kick' } });
  setupProtection(w.ctx);
  await w.ctx.commands.get('honeypot').run({ message: { ...w.message, delete: async () => { throw new Error('must not delete'); } }, guild: w.guild, args: ['test'] });
  assert.match(w.replies.at(-1), /Honeypot test/);
  assert.match(w.replies.at(-1), /<#10001>/);
  assert.match(w.replies.at(-1), /\*\*kicked\*\*/);
  assert.equal(w.sent.length, 0, 'no warning posted');
});

test('honeypot only acts in the resolved channel and keeps working after an ID-based rename', async () => {
  const w = world([
    { id: '10002', name: '🍯-honeypot', type: 0 },
    { id: '10001', name: 'honeypot', type: 0 },
  ], { honeypot: { enabled: true, channel: 'honeypot', action: 'kick' } });
  const handlers = new Map();
  w.ctx.client.on = (event, handler) => handlers.set(event, handler);
  w.ctx.isExempt = () => false;
  w.ctx.log = async () => {};
  setupProtection(w.ctx);
  const deleted = [];
  const kicked = [];
  const post = (channelId) => handlers.get(Events.MessageCreate)({
    ...w.message, id: channelId, channelId, content: 'test', guildId: G, guild: w.guild,
    delete: async () => deleted.push(channelId),
    member: { id: 'u', user: w.message.author, kick: async () => kicked.push(channelId) },
  });

  await post('10002');
  assert.deepEqual(deleted, []);
  assert.deepEqual(kicked, []);
  await post('10001');
  w.s.set(G, 'honeypot.channel', '10001');
  w.guild.channels.get('10001').name = 'renamed';
  await w.ctx.withGuild(w.guild, () => post('10001'));
  assert.deepEqual(deleted, ['10001', '10001']);
  assert.deepEqual(kicked, ['10001', '10001']);
});

// A guard for the next person who adds a channel check: channel settings hold IDs now (older ones names), so
// comparing a channel's name to a setting silently fails. Use ctx.findChannel / ctx.isChannelRef / ctx.inChannelList.
test('source guard: no code compares a channel NAME to a channel setting', () => {
  // The helpers themselves, snapshot code, and the voice hub (not settable with !set).
  const ALLOWED = new Set(['context.js', 'settings.js', 'autosetup.js', 'voice.js', 'channelcheck.js', 'setup.js']);
  const walk = (dir) => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : []; });
  const BAD = [
    /channels\??\.find\([^)]*\.name/, // guild.channels.find((c) => c.name === ...)
    /\.name(\?\.toLowerCase\(\))?\)? *[!=]==? *(config|cfg|opts|hp|sb)\b/, // channel.name === cfg.x
    /\.includes\(\s*(chName|channelName)\s*\)/, // ignoreChannels.includes(chName)
  ];
  const offenders = [];
  for (const file of walk(fileURLToPath(new URL('../src', import.meta.url)))) {
    if (ALLOWED.has(file.split(/[\\/]/).at(-1)) || /dashboard/.test(file)) continue;
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => { if (BAD.some((re) => re.test(line))) offenders.push(`${file}:${i + 1}: ${line.trim().slice(0, 100)}`); });
  }
  assert.deepEqual(offenders, [], 'compare channels with ctx.isChannelRef / ctx.inChannelList / ctx.findChannel instead');
});
