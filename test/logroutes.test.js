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
  channels.set('4', { id: '4', name: '📋 Moderation Logs' });
  assert.equal(ctx.logIgnored(guild, '4'), false);
  channels.delete('1');
  assert.equal(ctx.logIgnored(guild, '4'), true);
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
  const actions = [];
  ctx.log = async (g, ch, card) => { posted.push(card.toJSON()); return null; };
  ctx.attachActions = async (...args) => actions.push(args);
  setupLogging(ctx);
  const author = { id: 'u7', username: 'sam' };
  await handlers.get(Events.MessageDelete)({ id: 'm9', guildId: 'g', channelId: '3', author, content: 'hi', attachments: new Map([['a', { name: 'cat.png' }]]) });
  const card = posted.at(-1);
  assert.match(card.description, /\*\*Channel:\*\* <#3>[\s\S]*\*\*Message ID:\*\* `m9`[\s\S]*\*\*Message author:\*\* <@u7>/);
  assert.match(card.description, /1 attachment:\*\* cat\.png/);
  assert.deepEqual(card.fields, [{ name: 'Deleted content', value: '> hi', inline: false }]);

  const edit = handlers.get(Events.MessageUpdate);
  const edited = { id: 'm9', guild, guildId: 'g', channelId: '3', author, content: 'after', createdAt: new Date('2026-12-02T00:00:00Z') };
  await edit({ content: 'before' }, edited);
  assert.match(posted.at(-1).description, /\[m9\]\(https?:\/\/[^)]+\/channels\/g\/3\/m9\)/);
  assert.match(posted.at(-1).description, /<t:\d+:R>/);
  assert.deepEqual(posted.at(-1).fields, [
    { name: 'Before', value: '> before', inline: false },
    { name: 'After', value: '> after', inline: false },
  ]);
  await edit({ content: 'before' }, { ...edited, author: { id: 'wordle', bot: true } });
  assert.match(posted.at(-1).description, /<@wordle>/);
  await edit({ content: 'before' }, { ...edited, author: client.user });
  assert.equal(posted.length, 3);
  assert.equal(actions.length, 1);
});

test('activity embeds group invite, channel, user, and voice metadata', async () => {
  const { setupLogging } = await import('../src/features/logging.js');
  const { ChannelType, Events, PermissionFlags } = await import('@fluxerjs/core');
  const channels = new Map([
    ['news', { name: 'announcements', type: ChannelType.GuildAnnouncement }],
    ['voice', { name: 'General', userLimit: 2 }],
  ]);
  const guild = { id: 'g', channels };
  const handlers = new Map();
  const client = { on: (event, handler) => handlers.set(event, handler), guilds: new Map([['g', guild]]), user: { id: 'bot' } };
  const ctx = createContext({ client, config: { channels: {}, logging: { enabled: true, server: true, voice: true } }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-lr-')) });
  ctx.resolveUser = async (_guild, id) => ({ username: id, displayAvatarURL: () => `https://example.test/${id}.png` });
  const posted = [];
  ctx.log = async (_guild, _route, card) => posted.push(card.toJSON());
  setupLogging(ctx);
  const audit = (entry) => handlers.get(Events.GuildAuditLogEntryCreate)({ guildId: 'g', userId: 'staff', ...entry });

  await audit({ actionType: 40, id: '123456789123456789', targetId: 'abc', options: { channel_id: 'news' }, changes: [
    { key: 'max_age', newValue: 3600 }, { key: 'max_uses', newValue: 0 },
  ] });
  assert.match(posted.at(-1).description, /\*\*Code:\*\* `abc`[\s\S]*\*\*Expires:\*\* <t:\d+:R>[\s\S]*\*\*Max uses:\*\* ∞/);

  await audit({ actionType: 14, targetId: 'g', options: { channel_id: 'news' }, changes: [
    { key: 'allow', oldValue: String(PermissionFlags.ViewChannel), newValue: '0' },
  ] });
  assert.equal(posted.at(-1).title, 'News channel permissions updated');
  assert.match(posted.at(-1).description, /announcements · <#news>[\s\S]*@everyone[\s\S]*View channel/);
  assert.equal(posted.at(-1).footer.text, 'staff');

  await audit({ actionType: 25, targetId: 'member', changes: [{ key: '$add', newValue: [{ id: 'role' }] }] });
  assert.equal(posted.at(-1).title, 'User roles added');
  assert.match(posted.at(-1).description, /<@member>[\s\S]*\*\*Added:\*\* <@&role>/);
  assert.equal(posted.at(-1).thumbnail.url, 'https://example.test/member.png');

  const snapshot = (oldValue, newValue) => audit({
    actionType: 25, targetId: 'member', changes: [{ key: 'roles', oldValue, newValue }],
  });
  await snapshot(['10001', '10002'], ['10001', '10003']);
  assert.equal(posted.at(-1).title, 'User roles updated');
  assert.match(posted.at(-1).description, /\*\*Added:\*\* <@&10003>\n> \*\*Removed:\*\* <@&10002>/);
  assert.doesNotMatch(posted.at(-1).description, /10001/);
  const count = posted.length;
  await snapshot(['10001', '10002'], ['10002', '10001']);
  assert.equal(posted.length, count);

  handlers.get(Events.VoiceStatesSync)({ guildId: 'g', voiceStates: [{ user_id: 'already-here', channel_id: 'voice' }] });
  const voice = (channelId) => handlers.get(Events.VoiceStateUpdate)({ guild_id: 'g', user_id: 'member', channel_id: channelId });
  await voice('voice');
  assert.equal(posted.at(-1).title, 'User joined channel');
  assert.match(posted.at(-1).description, /\*\*Users:\*\* 2\/2/);
  await voice(null);
  assert.equal(posted.at(-1).title, 'User left channel');
  assert.match(posted.at(-1).description, /\*\*Users:\*\* 1\/2/);
});
