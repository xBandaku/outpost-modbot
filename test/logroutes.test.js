import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { describeAuditEntry, LOG_CATEGORIES, LOG_FALLBACK } from '../src/auditlog.js';

test('every activity-log action has a category; stickers and threads are described', () => {
  for (const [action, cat] of Object.entries(LOG_CATEGORIES)) assert.ok(cat, `action ${action}`);
  assert.equal(describeAuditEntry({ actionType: 90, userId: 'u', guildId: 'g' }).category, 'emojis');
  assert.match(describeAuditEntry({ actionType: 110, userId: 'u', guildId: 'g', targetId: 't' }).summary, /created the thread <#t>/);
  assert.equal(describeAuditEntry({ actionType: 22, userId: 'u', guildId: 'g', targetId: 't' }).category, 'moderation');
  assert.equal(describeAuditEntry({ actionType: 999, guildId: 'g' }).category, 'server', 'unknown actions go to server');
});

test('logTo: a category goes to its channel when it exists, else the fallback chain, else the default', () => {
  const channels = [{ id: '1', name: 'Channels Log' }, { id: '2', name: 'Server Events Logs' }];
  const guild = { channels: { find: (fn) => channels.find(fn) } };
  const config = { logging: { routes: { channels: 'channels log', members: 'Server Events Logs', emojis: 'gone' } }, channels: {} };
  const ctx = createContext({ client: { on() {} }, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-lr-')) });
  const routed = (cat, fallback) => ctx.logTo(guild, cat, LOG_FALLBACK[cat] ? ctx.logTo(guild, LOG_FALLBACK[cat], fallback) : fallback);
  assert.equal(routed('channels', 'logs'), 'channels log', 'names match regardless of case');
  assert.equal(routed('threads', 'logs'), 'channels log', 'threads fall back to the channels log');
  assert.equal(routed('members', 'logs'), 'Server Events Logs');
  assert.equal(routed('emojis', 'logs'), 'logs', 'a missing channel falls back to the default');
  assert.equal(routed('voice', 'logs'), 'logs');
});

test('message logging skips every log channel the bot uses, whatever it is called', async () => {
  const { setupLogging } = await import('../src/features/logging.js');
  const channels = new Map([['1', { id: '1', name: 'Moderation Logs' }], ['2', { id: '2', name: 'Voice Logs' }], ['3', { id: '3', name: 'general' }]]);
  channels.find = (fn) => [...channels.values()].find(fn);
  const config = { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'moderation logs', automodLog: 'automod-log' },
    logging: { enabled: true, messages: true, routes: { voice: 'Voice Logs' }, ignoreChannels: [] } };
  const ctx = createContext({ client: { on() {}, guilds: new Map() }, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-lr-')) });
  setupLogging(ctx);
  const guild = { channels };
  assert.equal(ctx.logIgnored(guild, '1'), true, 'mod log, matched ignoring case');
  assert.equal(ctx.logIgnored(guild, '2'), true, 'a routed log channel');
  assert.equal(ctx.logIgnored(guild, '3'), false, 'normal chat is still logged');
});

test('channel names never resolve to a voice channel or category with the same name', async () => {
  const { parseSetting } = await import('../src/settings.js');
  const list = [{ id: '1', name: 'General', type: 2 }, { id: '2', name: 'Logs', type: 4 }, { id: '3', name: 'logs', type: 0 }];
  const guild = { channels: { find: (fn) => list.find(fn), get: (id) => list.find((c) => c.id === id) } };
  const ctx = createContext({ client: { on() {} }, config: { channels: {} }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-lr-')) });
  assert.equal(ctx.findChannel(guild, 'general'), undefined, 'the voice channel "General" is not a #general');
  assert.equal(ctx.findChannel(guild, 'Logs').id, '3', 'the text channel, not the category');
  assert.match(parseSetting({ type: 'channel' }, 'General', guild).error, /No channel/);
  assert.equal(ctx.findChannel(guild, '3').name, 'logs', 'an ID resolves exactly');
  assert.equal(ctx.findChannel(guild, '1'), undefined, 'a voice channel ID is not postable');
  assert.deepEqual(parseSetting({ type: 'channel' }, 'logs', guild), { value: '3' });
});

test('message delete/edit cards name the channel and author and carry the IDs; deletes list attachments', async () => {
  const { setupLogging } = await import('../src/features/logging.js');
  const { Events } = await import('@fluxerjs/core');
  const channels = new Map([['1', { id: '1', name: 'mod-log' }], ['3', { id: '3', name: 'general' }]]);
  channels.find = (fn) => [...channels.values()].find(fn);
  const guild = { id: 'g', name: 'G', channels };
  const handlers = new Map();
  const client = { on: (e, fn) => handlers.set(e, fn), guilds: new Map([['g', guild]]), user: { id: 'bot' } };
  const config = { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'mod-log' }, logging: { enabled: true, messages: true, ignoreChannels: [] } };
  const ctx = createContext({ client, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-lr-')) });
  const posted = [];
  ctx.log = async (g, ch, card) => { posted.push(card.toJSON()); return null; };
  setupLogging(ctx);
  const author = { id: 'u7', username: 'sam' };
  await handlers.get(Events.MessageDelete)({ id: 'm9', guildId: 'g', channelId: '3', author, content: 'hi', attachments: new Map([['a', { name: 'cat.png' }]]) });
  const card = posted.at(-1);
  assert.deepEqual(card.fields.map((f) => [f.name, f.value]), [['Channel', '<#3>'], ['Author', '<@u7>']]);
  assert.match(card.description, /1 attachment:\*\* cat\.png/);
  assert.equal(card.footer.text, 'User ID u7 · Message ID m9 · Channel ID 3');
});
