import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupSupport } from '../src/features/support.js';

const realConfig = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const MEMBER = '20000';
const STAFF = '30000';

function world() {
  const handlers = new Map();
  const sent = [];
  const dms = [];
  const log = [];
  const thread = {
    id: 't1', name: '❓ question-member', members: { add: async (id) => log.push(`add ${id}`), remove: async (id) => log.push(`remove ${id}`) },
    messages: { fetch: async () => new Map() },
    edit: async (o) => log.push(`edit ${JSON.stringify(o)}`),
  };
  const panelChannel = { threads: { create: async () => thread } };
  const chans = [{ id: 'logs', name: 'logs' }, { id: 'mm', name: 'modmail' }];
  const perms = (id) => ({ has: (p) => id === STAFF && p === PermissionFlags.ModerateMembers });
  const guild = {
    id: 'g', name: 'Test Server', channels: { find: (fn) => chans.find(fn) }, roles: { find: () => null },
    members: { get: () => null, resolve: async (id) => ({ id, user: { id, username: id }, permissions: perms(id) }) },
  };
  const user = { id: MEMBER, username: 'member', bot: false, send: async (t) => dms.push(t), displayAvatarURL: () => null };
  let panelCount = 0;
  const client = {
    on: (e, fn) => handlers.set(e, [...(handlers.get(e) ?? []), fn]),
    user: { id: 'bot', username: 'Outpost_Guard' }, guilds: new Map([['g', guild]]),
    users: { resolve: async () => user },
    channels: {
      send: async (id, p) => { sent.push({ id, p }); const isPanel = p?.embeds?.[0]?.data?.title === '🔒 Ticket closed'; return { id: isPanel ? `panel${++panelCount}` : `m${sent.length}`, react: async () => {} }; },
      resolve: async (id) => (id === 't1' ? thread : panelChannel),
      fetchMessage: async () => ({ removeReaction: async (e, u) => log.push(`unreact ${e} ${u}`) }),
    },
  };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'logs' }, modmail: { enabled: true, channel: 'modmail' }, tickets: realConfig.tickets }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  setupSupport(ctx);
  const react = async (emoji, userId, messageId, channelId) => { for (const h of handlers.get('messageReactionAdd')) await h({ emoji: { name: emoji }, userId, user: userId === MEMBER ? user : undefined, messageId, channelId, reaction: { guildId: 'g' } }); };
  return { ctx, react, sent, dms, log, store: () => JSON.parse(readFileSync(join(ctx.dataDir, 'support.json'), 'utf8')) };
}

async function openTicket(w) {
  await w.ctx.commands.get('ticketpanel').run({ message: { id: 'cmd', channelId: 'tickets', delete: async () => {} } });
  await w.react('❓', MEMBER, 'm1', 'tickets');
}

test('the member can close their own ticket: removed from the thread, told, staff panel posted', async () => {
  const w = world();
  await openTicket(w);
  await w.react('🔒', MEMBER, 'intro', 't1');
  assert.ok(w.log.includes(`remove ${MEMBER}`), 'member removed from the thread');
  assert.match(w.dms.at(-1), /ticket in \*\*Test Server\*\* was closed\./);
  const panel = w.sent.find((s) => s.p?.embeds?.[0]?.data?.title === '🔒 Ticket closed');
  assert.match(panel.p.embeds[0].data.description, /📜.*🔓.*⛔/s);
  const data = w.store();
  assert.equal(data.threads[`ticket:${MEMBER}`], undefined, 'their ticket slot is free again');
  assert.equal(data.threads['closed:t1'].panelId, 'panel1');
  assert.ok(!w.log.some((l) => l.startsWith('edit')), 'thread not archived yet: staff decide');
});

test('random members cannot close someone else\'s ticket or use the staff panel', async () => {
  const w = world();
  await openTicket(w);
  await w.react('🔒', '99999', 'intro', 't1');
  assert.ok(w.log.includes('unreact 🔒 99999'));
  assert.ok(w.store().threads[`ticket:${MEMBER}`], 'still open');
  await w.react('🔒', MEMBER, 'intro', 't1');
  await w.react('⛔', MEMBER, 'panel1', 't1');
  assert.ok(w.log.includes(`unreact ⛔ ${MEMBER}`), 'the member cannot press staff buttons');
  assert.ok(w.store().threads['closed:t1']);
});

test('staff panel: 📜 saves a transcript, 🔓 reopens, ⛔ closes for good', async () => {
  const w = world();
  await openTicket(w);
  await w.react('🔒', STAFF, 'intro', 't1');
  await w.react('📜', STAFF, 'panel1', 't1');
  assert.ok(w.sent.some((s) => s.id === 'mm' && s.p.files?.length), 'transcript in #modmail');
  assert.equal(w.store().threads['closed:t1'].transcriptSaved, true);

  await w.react('🔓', STAFF, 'panel1', 't1');
  assert.ok(w.log.includes(`add ${MEMBER}`), 'member added back');
  assert.ok(w.store().threads[`ticket:${MEMBER}`], 'open again');

  await w.react('🔒', STAFF, 'intro', 't1');
  const transcriptsBefore = w.sent.filter((s) => s.p?.files?.length).length;
  await w.react('⛔', STAFF, 'panel2', 't1');
  assert.ok(w.log.some((l) => l === 'edit {"archived":true,"locked":true}'), 'archived + locked in one call');
  assert.deepEqual(w.store().threads, {}, 'forgotten');
  assert.equal(w.sent.filter((s) => s.p?.files?.length).length, transcriptsBefore + 1, '⛔ saves a transcript when none was saved since reopening');
});

test('a failed staff panel leaves the ticket open and accessible', async () => {
  const w = world();
  await openTicket(w);
  w.ctx.client.channels.send = async () => { throw new Error('panel unavailable'); };
  await w.react('🔒', MEMBER, 'intro', 't1');
  assert.ok(w.store().threads[`ticket:${MEMBER}`]);
  assert.ok(!w.log.includes(`remove ${MEMBER}`));
  assert.ok(!w.dms.some((text) => text.includes('was closed')));
});

test('overlapping member and moderator closures post one staff panel', async () => {
  const w = world();
  await openTicket(w);
  await Promise.all([w.react('🔒', MEMBER, 'intro', 't1'), w.react('🔒', STAFF, 'intro', 't1')]);
  assert.equal(w.sent.filter((s) => s.p?.embeds?.[0]?.data?.title === '🔒 Ticket closed').length, 1);
  assert.equal(w.dms.filter((s) => s.includes('was closed')).length, 1);
  assert.equal(w.store().threads['closed:t1'].panelId, 'panel1');
});
