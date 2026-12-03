import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, normalizeChannelName } from '../src/context.js';

const mk = (config = { channels: {} }) => createContext({ client: { on() {} }, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-ci-')) });

test('isChannelRef / inChannelList match a stored channel by ID or by older name', () => {
  const ctx = mk();
  const ch = { id: '123456789', name: 'Bot-Spam' };
  assert.equal(ctx.isChannelRef(ch, '123456789'), true, 'by ID');
  assert.equal(ctx.isChannelRef(ch, '<#123456789>'), true, 'by mention');
  assert.equal(ctx.isChannelRef(ch, 'bot-spam'), true, 'by name, any case');
  assert.equal(ctx.isChannelRef(ch, '999999999'), false);
  assert.equal(ctx.isChannelRef(ch, undefined), false);
  assert.equal(ctx.inChannelList(ch, ['general', '123456789']), true);
  assert.equal(ctx.inChannelList(ch, undefined), false);
});

test('channelLabel mentions a found channel, or a stale ID, and keeps a plain name as #name', () => {
  const ctx = mk();
  const guild = { channels: { get: (id) => (id === '123456789' ? { id, type: 0, name: 'logs' } : undefined), find: () => undefined } };
  assert.equal(ctx.channelLabel(guild, '123456789'), '<#123456789>');
  assert.equal(ctx.channelLabel(guild, '555555555'), '<#555555555>');
  assert.equal(ctx.channelLabel(guild, 'nope'), '#nope');
});

test('normalizeChannelName strips leading emoji/symbols and spaces, hyphens or underscores', () => {
  assert.equal(normalizeChannelName('🚨 Automod Log'), 'automodlog');
  assert.equal(normalizeChannelName('automod-log'), 'automodlog');
  assert.equal(normalizeChannelName('Automod_Log'), 'automodlog');
  assert.equal(normalizeChannelName('#general'), 'general');
  assert.equal(normalizeChannelName('💬 General'), 'general');
  assert.equal(normalizeChannelName('🗂️ Message Log'), 'messagelog');
  assert.equal(normalizeChannelName('✉️ Modmail'), 'modmail');
  assert.equal(normalizeChannelName('🛋️ Hangout'), 'hangout');
  assert.equal(normalizeChannelName('🛡️ Mod Log'), 'modlog');
  assert.equal(normalizeChannelName('get-roles'), 'getroles');
  assert.equal(normalizeChannelName('🎭 Get Roles'), 'getroles');
  assert.equal(normalizeChannelName('123456789012345678'), '123456789012345678', 'IDs are left alone');
  assert.equal(normalizeChannelName('<#123456789012345678>'), '123456789012345678');
});

function prettyGuild() {
  const list = [
    { id: '10', name: '💬 General', type: 0 },
    { id: '11', name: '🚨 Automod Log', type: 0 },
    { id: '12', name: '📜 Rules', type: 0 },
    { id: '13', name: '🎫 Tickets', type: 0 },
    { id: '14', name: '🛋️ Hangout', type: 0 },
    { id: '15', name: 'General', type: 2 }, // voice, must not win over #general
    { id: '16', name: '📝 Logs', type: 4 }, // category
  ];
  return { channels: { find: (fn) => list.find(fn), get: (id) => list.find((c) => c.id === id) } };
}

test('findChannel matches an ID, an exact name, or a pretty/decorated name', () => {
  const ctx = mk();
  const guild = prettyGuild();
  assert.equal(ctx.findChannel(guild, '11').name, '🚨 Automod Log', 'by ID');
  assert.equal(ctx.findChannel(guild, '<#12>').id, '12', 'by mention');
  assert.equal(ctx.findChannel(guild, '📜 Rules').id, '12', 'exact pretty name');
  assert.equal(ctx.findChannel(guild, 'automod-log').id, '11');
  assert.equal(ctx.findChannel(guild, 'Automod Log').id, '11');
  assert.equal(ctx.findChannel(guild, 'general').id, '10', 'slug matches pretty text channel, not the voice channel');
  assert.equal(ctx.findChannel(guild, 'hangout').id, '14');
  assert.equal(ctx.findChannel(guild, 'tickets').id, '13');
  assert.equal(ctx.findChannel(guild, 'logs'), undefined, 'a category is not postable even when the name matches');
  assert.equal(ctx.findChannel(guild, 'nope'), undefined);
});

test('isChannelRef / inChannelList match a pretty channel name to an older slug', () => {
  const ctx = mk();
  const ch = { id: '11', name: '🚨 Automod Log' };
  assert.equal(ctx.isChannelRef(ch, 'automod-log'), true);
  assert.equal(ctx.isChannelRef(ch, 'Automod Log'), true);
  assert.equal(ctx.isChannelRef(ch, '🚨 Automod Log'), true);
  assert.equal(ctx.isChannelRef(ch, '11'), true, 'ID still wins');
  assert.equal(ctx.isChannelRef(ch, 'message-log'), false);
  assert.equal(ctx.inChannelList(ch, ['logs', 'automod-log']), true);
});
