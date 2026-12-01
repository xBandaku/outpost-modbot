import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Settings, guildIdOf, parseSetting, SETTABLE } from '../src/settings.js';
import { createContext } from '../src/context.js';
import { setupSupport } from '../src/features/support.js';

const tmp = () => join(mkdtempSync(join(tmpdir(), 'modbot-')), 'settings.json');
const defaults = () => ({ prefix: '!', channels: { modLog: 'logs', automodLog: 'automod-log' }, roles: { staff: ['Admin'] } });

test('each server sees its own settings through the same config object; others keep the defaults', async () => {
  const s = new Settings(defaults(), tmp());
  const config = s.proxy();
  s.set('A', 'channels.modLog', 'mod-log');
  assert.equal(config.channels.modLog, 'logs', 'outside any server: defaults');
  s.run('A', () => assert.equal(config.channels.modLog, 'mod-log'));
  s.run('B', () => assert.equal(config.channels.modLog, 'logs'));
  // It follows async work too (event handlers await things).
  await s.run('A', async () => { await new Promise((r) => setTimeout(r, 5)); assert.equal(config.channels.modLog, 'mod-log'); });
  s.run('A', () => assert.equal(config.channels.automodLog, 'automod-log', 'untouched keys still come from defaults'));
});

test('settings survive a restart, reset goes back to the default, and !reload keeps overrides', () => {
  const path = tmp();
  new Settings(defaults(), path).set('A', 'prefix', '?');
  const again = new Settings(defaults(), path);
  assert.equal(again.for('A').prefix, '?');
  again.replaceDefaults({ ...defaults(), channels: { modLog: 'new-logs' } });
  assert.equal(again.for('A').prefix, '?', 'override kept after reload');
  assert.equal(again.for('A').channels.modLog, 'new-logs');
  again.reset('A', 'prefix');
  assert.equal(again.for('A').prefix, '!');
});

test('guildIdOf finds the server in event arguments', () => {
  assert.equal(guildIdOf([{ guildId: 'g1' }]), 'g1');
  assert.equal(guildIdOf([{ guild: { id: 'g2' } }]), 'g2');
  assert.equal(guildIdOf([{ reaction: { guildId: 'g3' } }]), 'g3');
  assert.equal(guildIdOf([null, { message: { guildId: 'g4' } }]), 'g4');
  assert.equal(guildIdOf([{ author: {} }]), null, 'a DM has no server');
});

test('parseSetting turns mentions and words into stored values', () => {
  const guild = {
    channels: { get: (id) => (id === '111111' ? { name: 'mod-log' } : null), find: (fn) => [{ name: 'mod-log' }].find(fn) },
    roles: { get: (id) => (id === '222222' ? { name: 'Staff' } : null), find: (fn) => [{ name: 'Staff' }, { name: 'Admin' }].find(fn) },
  };
  assert.deepEqual(parseSetting(SETTABLE.modlog, '<#111111>', guild), { value: 'mod-log' });
  assert.deepEqual(parseSetting(SETTABLE.modlog, '#mod-log', guild), { value: 'mod-log' });
  assert.match(parseSetting(SETTABLE.modlog, '#nope', guild).error, /No channel/);
  assert.deepEqual(parseSetting(SETTABLE.staffroles, '<@&222222> Admin', guild), { value: ['Staff', 'Admin'] });
  assert.deepEqual(parseSetting(SETTABLE.verification, 'off', guild), { value: false });
  assert.match(parseSetting(SETTABLE.verification, 'maybe', guild).error, /on.*off/);
  assert.deepEqual(parseSetting(SETTABLE.maxmentions, '8', guild), { value: 8 });
});

test('modmail: someone in two servers is asked which one, and their first message is sent after they pick', async () => {
  const sent = [];
  const replies = [];
  const mk = (id, name) => ({
    id, name,
    channels: { find: (fn) => [{ id: `mm-${id}`, name: 'modmail', threads: { create: async () => ({ id: `thread-${id}` }) } }].find(fn), get: () => null },
    roles: { find: () => null },
    members: { resolve: async () => ({ id: 'u' }), get: () => null },
  });
  const a = mk('A', 'Test Server');
  const b = mk('B', 'Other Place');
  const client = {
    on: () => {}, user: { id: 'bot', username: 'Outpost_Guard' }, guilds: new Map([['A', a], ['B', b]]),
    users: { resolve: async () => null },
    channels: { send: async (id, p) => { sent.push({ id, p }); return { id: 'm', react: async () => {} }; } },
  };
  const s = new Settings({ prefix: '!', roles: { exempt: [] }, channels: {}, modmail: { enabled: true, channel: 'modmail' } }, tmp());
  const ctx = createContext({ client, config: s.proxy(), dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  ctx.settings = s;
  ctx.withGuild = (g, fn) => s.run(typeof g === 'string' ? g : g.id, fn);
  setupSupport(ctx);
  const user = { id: 'u', username: 'member', bot: false, displayAvatarURL: () => null };
  const dm = (content) => ctx.onDirectMessage({ author: user, content, attachments: new Map(), react: async () => {}, reply: async (t) => replies.push(t) });

  await dm('I need help');
  assert.match(replies.at(-1), /Which server.*1\.\*\* Test Server.*2\.\*\* Other Place/s);
  assert.equal(sent.length, 0, 'nothing sent before they choose');
  await dm('2');
  assert.ok(sent.some((x) => x.id === 'thread-B'), 'opened in the chosen server');
  assert.match(replies.at(-1), /\*\*Other Place\*\* staff team/);
  const relayed = sent.filter((x) => x.id === 'thread-B' && x.p.embeds?.[0]?.data?.title === '💬 Member');
  assert.match(relayed[0].p.embeds[0].data.description, /I need help/, 'the held first message went through');
});

test('parseSetting: choices and channel lists', () => {
  const guild = { channels: { get: () => null, find: (fn) => [{ name: 'hangout' }, { name: 'memes' }].find(fn) }, roles: { get: () => null, find: () => null } };
  assert.deepEqual(parseSetting(SETTABLE.honeypotaction, 'Kick', guild), { value: 'kick' });
  assert.match(parseSetting(SETTABLE.honeypotaction, 'explode', guild).error, /ban, kick, timeout/);
  assert.deepEqual(parseSetting(SETTABLE.raidchannels, '#hangout, #memes', guild), { value: ['hangout', 'memes'] });
  assert.match(parseSetting(SETTABLE.raidchannels, '#hangout #nope', guild).error, /No channel/);
});
