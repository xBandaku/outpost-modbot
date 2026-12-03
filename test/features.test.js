import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags } from '@fluxerjs/core';
import { CaseStore, formatHistory } from '../src/cases.js';
import { JoinTracker, accountAgeDays, formatAge } from '../src/raid.js';
import { pickWinners, GiveawayStore } from '../src/giveaway.js';
import { describeAuditEntry, permissionDiff } from '../src/auditlog.js';
import { formatChanges, humanize, quote } from '../src/logstyle.js';
import { createContext } from '../src/context.js';
import { RecentRemovals } from '../src/removals.js';
import { setupModeration } from '../src/features/moderation.js';
import { setupMembers } from '../src/features/members.js';
import { setupLogging } from '../src/features/logging.js';
import { setupReactionRoles } from '../src/features/roles.js';
import { setupFun } from '../src/features/fun.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'modbot-'));
const idAt = (ms) => String((BigInt(ms) - 1420070400000n) << 22n);

// ---------- cases ----------

test('cases: numbered across the server, filtered per user, saved to disk', () => {
  const path = join(tmp(), 'cases.json');
  const store = new CaseStore(path);
  const a = store.add('g', { userId: 'u1', type: 'warn', moderatorId: 'm', reason: 'spam' });
  const b = store.add('g', { userId: 'u2', type: 'kick', moderatorId: 'm', reason: '' });
  const c = store.add('g', { userId: 'u1', type: 'timeout', moderatorId: 'm', reason: 'again', duration: '10m' });
  assert.deepEqual([a.id, b.id, c.id], [1, 2, 3]);
  assert.equal(b.reason, 'No reason given');
  assert.equal(new CaseStore(path).forUser('g', 'u1').length, 2);
  assert.equal(new CaseStore(path).get('g', 2).type, 'kick');
  assert.equal(store.get('other-server', 2), null);
});

test('cases: history lists newest first with duration', () => {
  const lines = formatHistory([
    { id: 1, type: 'warn', reason: 'first', at: '2026-11-01T00:00:00Z' },
    { id: 2, type: 'timeout', reason: 'second', duration: '1h', at: '2026-11-02T00:00:00Z' },
  ]);
  assert.match(lines[0], /#2.*timeout.*\(1h\).*second/);
  assert.match(lines[1], /#1.*warn/);
});

// ---------- raid + account age ----------

test('raid: fires once when joins burst past the limit, then cools down', () => {
  const t = new JoinTracker({ joins: 3, perSeconds: 10, cooldownMinutes: 5 });
  assert.equal(t.record(0), null);
  assert.equal(t.record(1000), null);
  assert.equal(t.record(2000), 3);
  assert.equal(t.record(3000), null, 'no repeat alert during cooldown');
  assert.equal(t.record(400_000), null, 'old joins aged out');
});

test('raid: slow joins never trigger', () => {
  const t = new JoinTracker({ joins: 3, perSeconds: 10 });
  for (let i = 0; i < 10; i++) assert.equal(t.record(i * 20_000), null);
});

test('account age: decoded from the user ID', () => {
  const now = 1_800_000_000_000;
  assert.equal(Math.round(accountAgeDays(idAt(now - 2 * 86400e3), now)), 2);
  assert.equal(formatAge(0.5), '12 hours');
  assert.equal(formatAge(3), '3 days');
  assert.equal(formatAge(400), '13 months');
  assert.equal(formatAge(1000), '2 years');
});

// ---------- giveaways ----------

test('giveaways: picks distinct non-bot winners', () => {
  const users = [{ id: 'a' }, { id: 'bot', bot: true }, { id: 'b' }, { id: 'c' }];
  const winners = pickWinners(users, 2, () => 0);
  assert.deepEqual(winners.map((u) => u.id), ['a', 'b']);
  assert.equal(pickWinners(users, 10).length, 3, 'never more winners than real entrants');
  assert.equal(pickWinners([], 1).length, 0);
});

test('giveaways: store tracks running and ended', () => {
  const path = join(tmp(), 'g.json');
  const store = new GiveawayStore(path);
  store.add({ messageId: 'm1', prize: 'Key', ended: false });
  store.add({ messageId: 'm2', prize: 'Skin', ended: false });
  store.markEnded('m1', ['u1']);
  const reloaded = new GiveawayStore(path);
  assert.deepEqual(reloaded.running().map((g) => g.messageId), ['m2']);
  assert.deepEqual(reloaded.get('m1').winnerIds, ['u1']);
});

// ---------- activity log descriptions ----------

test('audit: permission changes use readable names', () => {
  const { added, removed } = permissionDiff(String(PermissionFlags.KickMembers), String(PermissionFlags.BanMembers), PermissionFlags);
  assert.ok(added.includes('Ban members'));
  assert.ok(removed.includes('Kick members'));
});

test('audit: role edit reads as a sentence with readable changes', () => {
  const d = describeAuditEntry({
    actionType: 31, userId: 'u9', targetId: 'r1',
    changes: [{ key: 'name', oldValue: 'Mod', newValue: 'Moderator' }, { key: 'permissions', oldValue: '0', newValue: String(PermissionFlags.KickMembers) }],
  }, PermissionFlags);
  assert.match(d.title, /Role edited/);
  assert.equal(d.kind, 'update');
  assert.equal(d.summary, '<@u9> edited the role <@&r1>.');
  assert.ok(d.details.includes('• **Name:** `Mod` → `Moderator`'));
  assert.ok(d.details.includes('✅ Gained: Kick members'));
});

test('audit: channel/member targets are mentions; message deletes skipped; unknown actions still described', () => {
  assert.equal(describeAuditEntry({ actionType: 10, userId: 'u', targetId: 'c1', changes: [] }).summary, '<@u> created <#c1>.');
  assert.equal(describeAuditEntry({ actionType: 20, userId: 'u', targetId: 'x', changes: [] }).summary, '<@u> kicked <@x>.');
  assert.equal(describeAuditEntry({ actionType: 72, userId: 'u' }), null);
  assert.match(describeAuditEntry({ actionType: 999, userId: 'u' }).title, /#999/);
});

test('audit: permission overrides name the role and channel in plain words', () => {
  const d = describeAuditEntry({
    actionType: 13, userId: 'u', targetId: 'role9', options: { channel_id: 'chan1', type: '0' },
    changes: [{ key: 'id', newValue: 'role9' }, { key: 'type', newValue: 0 }, { key: 'allow', oldValue: '0', newValue: String(PermissionFlags.SendMessages) }],
  }, PermissionFlags);
  assert.equal(d.summary, '<@u> added permissions for <@&role9> in <#chan1>.');
  assert.deepEqual(d.details, ['✅ Allowed: Send messages']);
});

test('audit: channel creation hides empty defaults and ID noise', () => {
  const d = describeAuditEntry({ actionType: 10, userId: 'u', targetId: 'c1', changes: [
    { key: 'name', newValue: 'starboard' }, { key: 'topic', newValue: null }, { key: 'nsfw', newValue: false },
    { key: 'rtc_region', newValue: null }, { key: 'parent_id', newValue: '5' }, { key: 'rate_limit_per_user', newValue: 0 },
  ] });
  assert.deepEqual(d.details, ['• **Name:** `starboard`', '• **Category:** <#5>']);
});

test('links: emoji cards show the emoji itself', () => {
  const added = describeAuditEntry({ actionType: 60, userId: 'u', targetId: 'e1', changes: [{ key: 'name', newValue: 'rooHi' }, { key: 'animated', newValue: false }] });
  assert.equal(added.summary, '<@u> added the emoji <:rooHi:e1> `:rooHi:`.');
  assert.deepEqual(added.details, [], 'name/animated not repeated below');
  const renamed = describeAuditEntry({ actionType: 61, userId: 'u', targetId: 'e2', changes: [{ key: 'name', oldValue: 'old', newValue: 'rooRave' }, { key: 'animated', newValue: true }] });
  assert.equal(renamed.summary, '<@u> renamed the emoji <a:rooRave:e2> from `:old:` to `:rooRave:`.');
  const deleted = describeAuditEntry({ actionType: 62, userId: 'u', targetId: 'e3', changes: [{ key: 'name', oldValue: 'gone' }] });
  assert.equal(deleted.summary, '<@u> deleted the emoji `:gone:`.');
});

test('links: invites name their channel and the code is clickable', () => {
  const d = describeAuditEntry({ actionType: 40, userId: 'u', targetId: 'abc', changes: [
    { key: 'code', newValue: 'abc' }, { key: 'channel_id', newValue: 'c9' }, { key: 'inviter_id', newValue: 'u' }, { key: 'max_uses', newValue: 5 },
  ] }, {}, { inviteBase: 'https://x.test/invite' });
  assert.equal(d.summary, '<@u> created an invite to <#c9>.');
  assert.deepEqual(d.details, ['• **Invite:** [abc](https://x.test/invite/abc)', '• **Invited by:** <@u>', '• **Max uses:** 5']);
});

test('links: moved channels and role changes use mentions', () => {
  assert.deepEqual(formatChanges([{ key: 'parent_id', oldValue: 'a', newValue: 'b' }], {}), ['• **Category:** <#a> → <#b>']);
  assert.deepEqual(formatChanges([{ key: '$remove', oldValue: [{ id: 'r1', name: 'Member' }] }], {}), ['➖ Removed role: <@&r1>']);
});

test('links: jump-to-message URLs match Outpost', () => {
  const ctx = createContext({ client: {}, config: { roles: { exempt: [] } }, dataDir: tmp(), appUrl: 'https://outpost.unknowngamer.dev' });
  assert.equal(ctx.messageUrl('g', 'c', 'm'), 'https://outpost.unknowngamer.dev/channels/g/c/m');
  assert.match(ctx.jumpLink('g', 'c', 'm'), /^\[Jump to message ↗\]\(https:\/\/outpost\.unknowngamer\.dev\/channels\/g\/c\/m\)$/);
});

test('logstyle: images say "changed" instead of hashes; roles and quotes read plainly', () => {
  assert.deepEqual(formatChanges([{ key: 'icon_hash', oldValue: null, newValue: 'abc' }, { key: 'banner_hash', oldValue: 'a', newValue: 'b' }], {}),
    ['🖼️ Icon set', '🖼️ Banner changed']);
  assert.deepEqual(formatChanges([{ key: '$add', newValue: [{ name: 'Trusted' }] }], {}), ['➕ Added role: Trusted']);
  assert.equal(humanize('ManageMessages'), 'Manage messages');
  assert.equal(quote('a\nb'), '> a\n> b');
  assert.equal(quote(''), '> *(no text)*');
});

// ---------- wiring: every feature loads against a fake client ----------

test('wiring: all features register their commands and events', () => {
  const handlers = new Map();
  const fakeClient = {
    on: (event, fn) => handlers.set(event, [...(handlers.get(event) ?? []), fn]),
    guilds: new Map(),
    user: { id: 'bot' },
  };
  const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url)));
  config.ai.enabled = false;
  const ctx = createContext({ client: fakeClient, config, dataDir: tmp() });
  ctx.removals = new RecentRemovals();
  setupModeration(ctx);
  setupMembers(ctx);
  setupLogging(ctx);
  setupReactionRoles(ctx);
  setupFun(ctx);

  const names = [...ctx.commands.keys()];
  for (const n of ['warn', 'history', 'case', 'mute', 'unmute', 'kick', 'ban', 'purge', 'rolemenu', 'serverinfo', 'userinfo', 'giveaway', 'gend', 'greroll']) {
    assert.ok(names.includes(n), `command ${n} registered`);
  }
  for (const e of ['messageUpdate', 'messageDelete', 'guildAuditLogEntryCreate', 'voiceStateUpdate', 'guildMemberAdd', 'guildMemberRemove', 'messageReactionAdd', 'messageReactionRemove']) {
    assert.ok(handlers.has(e), `listens to ${e}`);
  }
  assert.equal(typeof ctx.onUserMessage, 'function');
});

test('moderation warning logs show the case number, target avatar and moderator', async () => {
  const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url)));
  config.warnings.expireDays = 30;
  const client = { on() {}, guilds: new Map(), user: { id: 'bot' } };
  const ctx = createContext({ client, config, dataDir: tmp() });
  let card;
  ctx.log = async (_guild, _channel, embed) => { card = embed.toJSON(); };
  setupModeration(ctx);
  const warning = await ctx.recordCase({ id: 'g' }, {
    target: { id: 'member', user: { displayAvatarURL: () => 'https://example.test/member.png' } },
    moderator: { id: 'staff', user: { username: 'Panda', displayAvatarURL: () => 'https://example.test/staff.png' } },
    type: 'warn', title: 'Member warned (1 total)', reason: 'Spam',
  });
  assert.equal(card.title, `Warn · Case #${warning.id}`);
  assert.match(card.description, /\*\*User:\*\* <@member>\n> \*\*Reason:\*\* Spam\n> \*\*Duration:\*\* 30 days/);
  assert.equal(card.thumbnail.url, 'https://example.test/member.png');
  assert.equal(card.footer.text, 'Panda');
});

test('context: embeds put long text full-width and short facts inline', () => {
  const ctx = createContext({ client: {}, config: { roles: { exempt: [] } }, dataDir: tmp() });
  const fields = ctx.embed('info', 'T', [['Member', 'x'], ['Message', 'long text'], null]).toJSON().fields;
  assert.deepEqual(fields.map((f) => [f.name, f.inline]), [['Member', true], ['Message', false]]);
});
