import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { setupSupport } from '../src/features/support.js';

const realConfig = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));

function world(tickets = realConfig.tickets, { addFails = false } = {}) {
  const handlers = new Map();
  const sent = [];
  const reacted = [];
  const threads = [];
  const deleted = [];
  const dms = [];
  const roles = [{ id: 'modRole', name: 'Moderator' }, { id: 'adminRole', name: 'Admin' }];
  const logs = { id: 'logs', name: 'logs' };
  const guild = { id: 'g', name: 'Test Server', channels: { find: (fn) => [logs].find(fn) }, roles: { find: (fn) => roles.find(fn) }, members: { get: () => null } };
  const panelChannel = { threads: { create: async (o) => { threads.push(o); const id = `t${threads.length}`; return { id, delete: async () => deleted.push(id), members: { add: async () => { if (addFails) throw new Error('Missing permissions'); } } }; } } };
  const user = { id: '20000', username: 'member', bot: false, send: async (t) => dms.push(t), displayAvatarURL: () => null };
  const client = {
    on: (e, fn) => handlers.set(e, [...(handlers.get(e) ?? []), fn]),
    user: { id: 'bot', username: 'Outpost_Guard' },
    guilds: new Map([['g', guild]]),
    users: { resolve: async () => user },
    channels: {
      send: async (id, p) => { sent.push({ id, p }); return { id: `msg${sent.length}`, react: async (e) => reacted.push(e) }; },
      resolve: async () => panelChannel,
      fetchMessage: async () => ({ removeReaction: async () => {} }),
    },
  };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'logs' }, modmail: { enabled: true, channel: 'modmail', pingRole: 'Moderator' }, tickets }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  setupSupport(ctx);
  const reactions = handlers.get('messageReactionAdd');
  const react = async (emoji, messageId = 'msg1') => { for (const h of reactions) await h({ emoji: { name: emoji }, userId: user.id, user, messageId, channelId: 'tickets', reaction: { guildId: 'g' } }); };
  const postPanel = () => ctx.commands.get('ticketpanel').run({ message: { id: 'cmd', channelId: 'tickets', delete: async () => {} } });
  return { react, postPanel, sent, reacted, threads, deleted, dms };
}

test('ticket panel lists every category and adds one reaction each', async () => {
  const w = world();
  await w.postPanel();
  assert.deepEqual(w.reacted, ['🚨', '📝', '❓']);
  const text = w.sent[0].p.embeds[0].data?.description ?? w.sent[0].p.embeds[0].description;
  assert.match(text, /🚨 \*\*Report\*\*/);
  assert.match(text, /📝 \*\*Appeal\*\*/);
});

test('each category opens its own kind of thread and pings its own role', async () => {
  const w = world();
  await w.postPanel();
  await w.react('📝');
  assert.equal(w.threads[0].name, '📝 appeal-member');
  const intro = w.sent.find((s) => s.id === 't1');
  assert.match(intro.p.content, /<@&adminRole>/, 'appeals ping Admin');
  assert.match(intro.p.embeds[0].data?.description ?? intro.p.embeds[0].description, /case number/);
  const log = w.sent.find((s) => s.id === 'logs');
  assert.match(log.p.embeds[0].data?.title ?? log.p.embeds[0].title, /Ticket opened: Appeal/);
});

test('one open ticket at a time, whatever the category', async () => {
  const w = world();
  await w.postPanel();
  await w.react('🚨');
  await w.react('❓');
  assert.equal(w.threads.length, 1);
});

test('without categories in config, the classic 📩 panel still works', async () => {
  const w = world({ enabled: true });
  await w.postPanel();
  assert.deepEqual(w.reacted, ['📩']);
  await w.react('📩');
  assert.equal(w.threads[0].name, '📩 general-member');
});

test('reactions that are not a category, or on other messages, are ignored', async () => {
  const w = world();
  await w.postPanel();
  await w.react('🍕');
  await w.react('🚨', 'someOtherMessage');
  assert.equal(w.threads.length, 0);
});

test('an account Outpost will not let into threads gets sent to modmail, and no empty thread is left', async () => {
  const w = world(realConfig.tickets, { addFails: true });
  await w.postPanel();
  await w.react('❓');
  assert.deepEqual(w.deleted, ['t1'], 'the empty thread is deleted');
  assert.match(w.dms.at(-1), /reply here/);
  assert.ok(!w.sent.some((s) => s.id === 't1'), 'no intro posted');
  await w.react('❓');
  assert.equal(w.threads.length, 2, 'no stuck "already have a ticket" state');
});
