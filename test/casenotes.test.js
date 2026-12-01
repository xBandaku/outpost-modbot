import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags } from '@fluxerjs/core';
import { CaseStore, formatHistory } from '../src/cases.js';
import { createContext } from '../src/context.js';
import { setupModeration } from '../src/features/moderation.js';

test('CaseStore.editReason keeps the old reason and survives a reload', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'modbot-')), 'cases.json');
  const store = new CaseStore(path);
  store.add('g', { userId: 'u1', type: 'warn', moderatorId: 'm1', reason: 'spam' });
  const r = store.editReason('g', 1, 'posting scam links', 'm2');
  assert.equal(r.old, 'spam');
  const again = new CaseStore(path).get('g', 1);
  assert.equal(again.reason, 'posting scam links');
  assert.deepEqual(again.edits.map((e) => [e.by, e.old]), [['m2', 'spam']]);
  assert.match(formatHistory([again])[0], /\(edited\)/);
  assert.equal(store.editReason('g', 99, 'x', 'm1'), null);
});

function world() {
  const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
  config.ai = { enabled: false };
  config.automod.linkScan = { enabled: false }; // no network in tests
  const logs = [];
  const logChannel = { id: 'logs', name: config.channels.modLog };
  const guild = { id: 'g', name: 'Test Server', channels: { find: (fn) => [logChannel].find(fn), get: () => null }, members: { get: () => null } };
  const client = {
    on: () => {}, user: { id: 'bot' }, guilds: new Map([['g', guild]]),
    users: { resolve: async () => null },
    channels: { send: async (id, p) => { logs.push(p.embeds?.[0]?.data?.title ?? p.embeds?.[0]?.title); return { id: 'x' }; } },
  };
  const ctx = createContext({ client, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  setupModeration(ctx);
  const run = async (name, args, moderator) => {
    const out = [];
    await ctx.commands.get(name).run({ message: { mentions: [], reply: async (t) => out.push(t) }, guild, moderator, args });
    return out[0];
  };
  const mod = (id, perms = []) => ({ id, user: { username: id }, permissions: { has: (p) => perms.includes(p) } });
  return { ctx, run, mod, logs };
}

test('!note adds a note case without punishing, and it shows in !history', async () => {
  const w = world();
  const reply = await w.run('note', ['123456', 'seems', 'to', 'be', 'an', 'alt'], w.mod('m1'));
  assert.match(reply, /Note added .*(case #1)/);
  const c = w.ctx.cases.get('g', 1);
  assert.equal(c.type, 'note');
  assert.equal(c.reason, 'seems to be an alt');
  assert.match(await w.run('history', ['123456'], w.mod('m1')), /📌 \*\*note\*\*: seems to be an alt/);
  assert.equal(await w.run('note', ['123456'], w.mod('m1')).then((r) => /Usage/.test(r)), true);
});

test('!reason: own cases yes, others need Manage server, and the edit is logged', async () => {
  const w = world();
  await w.run('note', ['123456', 'first'], w.mod('m1'));
  assert.match(await w.run('reason', ['1', 'changed'], w.mod('m2')), /Only they/);
  assert.equal(w.ctx.cases.get('g', 1).reason, 'first');
  assert.match(await w.run('reason', ['#1', 'fixed', 'typo'], w.mod('m1')), /Updated/);
  assert.equal(w.ctx.cases.get('g', 1).reason, 'fixed typo');
  assert.match(await w.run('reason', ['1', 'admin', 'edit'], w.mod('admin', [PermissionFlags.ManageGuild])), /Updated/);
  assert.equal(w.ctx.cases.get('g', 1).edits.length, 2);
  assert.ok(w.logs.some((t) => /Case #1 reason changed/.test(t)));
  assert.match(await w.run('reason', ['77', 'x'], w.mod('m1')), /No case/);
});
