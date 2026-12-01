import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags as P } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { planAutoSetup, plainName } from '../src/autosetup.js';
import { setupAutoSetup, snapshotGuild } from '../src/features/autosetup.js';
import { SETTABLE, getPath } from '../src/settings.js';

// Shaped like a real gaming server (names with emoji and look-alike letters).
const CHANNELS = [
  [0, 'hοnеypօt'], [4, '🏰 START HERE'], [0, 'welcome'], [0, 'rules'], [0, 'accept-the-rules'], [0, 'choose-your-worlds'],
  [0, 'announcements'], [0, 'server-status'], [15, 'suggestions'], [0, 'general'], [0, 'introductions'], [2, 'Haven Lobby'],
  [0, 'open-a-ticket'], [0, 'known-issues'], [0, 'free-games'],
].map(([type, name], i) => ({ id: `c${i}`, name, type }));
const ROLES = [
  ['⚒️ Haven Master', 50, P.Administrator], ['🛡️ Warden', 40, P.BanMembers | P.KickMembers | P.ModerateMembers],
  ['🔧 Server Operator', 30, P.ManageGuild], ['🩹 Support Crew', 20, P.ManageMessages], ['⚔️ Havenborn', 10, 0n],
  ['OutPost Head Bot', 45, P.Administrator], ['🎉 Event Alerts', 5, 0n],
].map(([name, position, bits], i) => ({ id: `r${i}`, name, position, _permissions: String(bits) }));

function guildLike(memberCount = 120) {
  const toMap = (list) => new Map(list.map((x) => [x.id, x]));
  const channels = toMap(CHANNELS);
  channels.find = (fn) => CHANNELS.find(fn);
  const roles = toMap([...ROLES, { id: 'g', name: '@everyone', position: 0, _permissions: '0' }]);
  roles.find = (fn) => [...roles.values()].find(fn);
  return { id: 'g', name: 'Example Gaming', memberCount, channels, roles, members: { me: { roles: { cache: new Map([['r5', ROLES[5]]]) } } } };
}

const defaults = { prefix: '!', roles: { exempt: [], muted: 'Muted', member: 'Member', staff: ['Moderator'] }, channels: { modLog: 'logs', automodLog: 'automod-log' },
  logging: { messageChannel: 'message-log' }, welcome: { channel: 'welcome' }, honeypot: { enabled: true, channel: 'honeypot', action: 'ban' }, automod: { enabled: true }, leveling: { enabled: true }, raid: { enabled: true } };
const getter = (cfg) => (name) => getPath(cfg, SETTABLE[name].path);

test('plainName folds look-alike letters and drops emoji', () => {
  assert.equal(plainName('hοnеypօt'), 'honeypot');
  assert.equal(plainName('🛡️ Warden'), 'warden');
});

test('planner maps channels and staff roles, sizes features to the server, and leaves the bot role out', () => {
  const plan = planAutoSetup(snapshotGuild(guildLike(120), guildLike().members.me), getter(defaults));
  const by = Object.fromEntries(plan.changes.map((c) => [c.setting, c]));
  assert.equal(by.honeypotchannel.value, 'hοnеypօt', 'found despite look-alike letters');
  assert.match(by.honeypotchannel.why, /banned/);
  assert.equal(by.rules.value, 'rules');
  assert.equal(by.verifychannel.value, 'accept-the-rules');
  assert.equal(by.freegames.value, 'free-games');
  assert.equal(by.goodbye.value, 'welcome');
  assert.deepEqual(by.staffroles.value, ['⚒️ Haven Master', '🛡️ Warden', '🔧 Server Operator', '🩹 Support Crew']);
  assert.equal(by.modrole.value, '🩹 Support Crew');
  assert.ok(!('welcome' in by), 'already right, so not listed');
  assert.ok(!('raid' in by), 'raid stays on for 120 members');
  assert.ok(!('verification' in by), 'no Member/Verified role: not turned on');
  assert.ok(plan.notes.some((n) => /accept-the-rules.*no Member\/Verified role/.test(n)));
  assert.ok(plan.notes.some((n) => /No mod log channel/.test(n)));
  assert.ok(plan.notes.some((n) => /No Muted role/.test(n)));
  const small = planAutoSetup(snapshotGuild(guildLike(6)), getter(defaults));
  assert.equal(small.changes.find((c) => c.setting === 'raid').value, false);
  assert.equal(small.changes.find((c) => c.setting === 'leveling').value, false);
});

function world() {
  const sent = [];
  const handlers = new Map();
  const set = [];
  const client = {
    on: (e, fn) => handlers.set(e, fn), user: { id: 'bot' }, guilds: new Map(),
    channels: { send: async (id, body) => { const m = { id: `m${sent.length}`, body, reactions: [], react: async (e) => m.reactions.push(e) }; sent.push(m); return m; } },
  };
  const ctx = createContext({ client, config: defaults, dataDir: mkdtempSync(join(tmpdir(), 'modbot-as-')) });
  ctx.settings = { for: () => defaults, set: (...a) => set.push(a) };
  setupAutoSetup(ctx);
  const run = () => ctx.commands.get('autosetup').run({ guild: guildLike(), moderator: { id: 'admin' }, message: { channelId: 'staff', reply: async (t) => sent.push({ body: t }) } });
  const react = (messageId, userId, name) => handlers.get('messageReactionAdd')({ messageId, userId, emoji: { name } });
  return { ctx, sent, set, run, react };
}

test('!autosetup shows a summary and changes nothing until the same admin reacts ✅', async () => {
  const w = world();
  assert.equal(w.ctx.commands.get('autosetup').perm, P.ManageGuild);
  const msg = await w.run();
  const card = msg.body.embeds[0].toJSON();
  assert.match(card.title, /Auto-setup for Example Gaming/);
  assert.match(card.description, /120\*\* members/);
  assert.match(card.description, /React ✅ to apply/);
  assert.deepEqual(msg.reactions, ['✅', '❌']);
  assert.equal(w.set.length, 0, 'nothing applied yet');
  await w.react(msg.id, 'someone-else', '✅');
  assert.equal(w.set.length, 0, 'only the admin who asked can confirm');
  await w.react(msg.id, 'admin', '✅');
  assert.ok(w.set.length >= 8);
  assert.ok(w.set.some(([g, path, v]) => g === 'g' && path === 'freeGames.channel' && v === 'free-games'));
  assert.match(w.sent.at(-1).body, /Applied \d+ settings/);
  const before = w.set.length;
  await w.react(msg.id, 'admin', '✅');
  assert.equal(w.set.length, before, 'a second ✅ does nothing');
});

test('❌ cancels without changes', async () => {
  const w = world();
  const msg = await w.run();
  await w.react(msg.id, 'admin', '❌');
  assert.equal(w.set.length, 0);
  assert.match(w.sent.at(-1).body, /cancelled; nothing was changed/);
});
