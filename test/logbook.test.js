import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { setupLogbook } from '../src/features/logbook.js';

test('log cards are still posted and also kept for the dashboard, newest first, per server', async () => {
  const sent = [];
  const guild = { id: 'g', name: 'G', channels: { find: (fn) => [{ id: 'c', name: 'logs' }].find(fn) } };
  const client = { on() {}, guilds: new Map([['g', guild]]), channels: { send: async (id, b) => { sent.push(id); return { id: 'm' }; } } };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'logs' } }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-lb-')) });
  setupLogbook(ctx);
  await ctx.log(guild, 'logs', ctx.card({ kind: 'danger', title: '🔨 Banned', summary: 'Sam was banned', fields: [['Reason', 'spam']] }));
  await ctx.log(guild, 'logs', ctx.card({ kind: 'info', title: '⚙️ Setting changed', summary: 'x' }));
  assert.deepEqual(sent, ['c', 'c']);
  const list = ctx.logbook.list('g');
  assert.deepEqual(list.map((e) => e.title), ['⚙️ Setting changed', '🔨 Banned']);
  assert.match(list[1].description, /Sam was banned/);
  assert.equal(list[1].fields[0].value, 'spam');
  assert.deepEqual(ctx.logbook.list('other'), []);
  await ctx.log(guild, 'missing-channel', ctx.card({ kind: 'info', title: 'x', summary: 'y' }));
  assert.equal(ctx.logbook.list('g')[0].posted, false, 'flagged when the channel is missing');
  assert.equal(list[0].posted, true);
  ctx.logbook.flush();
});
