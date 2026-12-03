import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupReminders, defuse } from '../src/features/remind.js';

function world({ dataDir = mkdtempSync(join(tmpdir(), 'modbot-')), channelGone = false } = {}) {
  const handlers = new Map();
  const sent = [];
  const dms = [];
  const client = {
    on: (e, fn) => handlers.set(e, fn), user: { id: 'bot' }, guilds: new Map(),
    users: { resolve: async () => ({ send: async (t) => dms.push(t) }) },
    channels: { send: async (id, t) => { if (channelGone) throw new Error('Unknown Channel'); sent.push({ id, t }); return { id: 'x' }; } },
  };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: {} }, dataDir });
  setupReminders(ctx);
  const run = async (name, args, userId = '60000') => {
    const out = [];
    await ctx.commands.get(name).run({ guild: { id: 'g' }, args, moderator: { id: userId }, message: { id: 'm1', channelId: 'staff', reply: async (t) => out.push(t) } });
    return out[0];
  };
  return { ctx, run, sent, dms, dataDir, ready: () => handlers.get('ready')() };
}

test('!remind saves a reminder, and it is delivered in the same channel with a jump link', async () => {
  const w = world();
  assert.match(await w.run('remind', ['2h', 'check', 'the', 'new', 'members']), /in \*\*2h\*\*.*Reminder #1/);
  const [r] = w.ctx.reminders.store.data.reminders;
  assert.ok(Math.abs(r.at - (Date.now() + 2 * 3600e3)) < 5000);
  await w.ctx.reminders.deliver(r);
  assert.equal(w.sent[0].id, 'staff');
  assert.match(w.sent[0].t, /⏰ <@60000> reminder from .* ago: check the new members/);
  assert.match(w.sent[0].t, /channels\/g\/staff\/m1/);
  assert.equal(w.ctx.reminders.store.data.reminders.length, 0, 'removed once delivered');
});

test('reminders survive a restart; overdue ones go out on startup', async () => {
  const w = world();
  await w.run('remind', ['1m', 'later']);
  w.ctx.reminders.store.data.reminders[0].at = Date.now() - 1000;
  w.ctx.reminders.store.save();
  const after = world({ dataDir: w.dataDir });
  after.ready();
  await new Promise((r) => setTimeout(r, 20));
  assert.match(after.sent[0].t, /later/);
});

test('falls back to a DM if the channel is gone', async () => {
  const w = world({ channelGone: true });
  await w.run('remind', ['1m', 'x']);
  await w.ctx.reminders.deliver(w.ctx.reminders.store.data.reminders[0]);
  assert.match(w.dms[0], /reminder/);
});

test('!reminders and !unremind only touch your own; bad input and limits are refused', async () => {
  const w = world();
  await w.run('remind', ['1d', 'mine']);
  await w.run('remind', ['1d', 'theirs'], '70000');
  assert.match(await w.run('reminders', []), /#1.*mine/);
  assert.doesNotMatch(await w.run('reminders', []), /theirs/);
  assert.match(await w.run('unremind', ['2']), /no reminder #2/, "can't cancel someone else's");
  assert.match(await w.run('unremind', ['#1']), /Cancelled reminder #1/);
  assert.match(await w.run('remind', ['soon', 'x']), /Usage/);
  assert.match(await w.run('remind', ['400d', 'x']), /365 days/);
  for (let i = 0; i < 10; i++) await w.run('remind', ['1d', `r${i}`]);
  assert.match(await w.run('remind', ['1d', 'one too many']), /already have 10/);
  assert.equal(w.ctx.commands.get('remind').perm, PermissionFlags.ModerateMembers, 'staff only');
});

test('reminder text can never mass-ping', () => {
  assert.equal(defuse('hey @everyone and @here <@&123>'), 'hey @​everyone and @​here @role');
});

test('failed channel and DM delivery survive restart and retry once', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const w = world({ channelGone: true });
  await w.run('remind', ['1m', 'review']);
  w.ctx.client.users.resolve = async () => ({ send: async () => { throw new Error('unavailable'); } });
  t.mock.timers.tick(60000);
  await new Promise((resolve) => setImmediate(resolve));
  const restarted = world({ dataDir: w.dataDir });
  assert.equal(restarted.ctx.reminders.store.data.reminders.length, 1);
  // Cancel the first instance's timers to model a stopped process.
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: restarted.ctx.reminders.store.data.reminders[0].retryAt - 60000 });
  restarted.ready();
  t.mock.timers.tick(59999);
  assert.equal(restarted.sent.length, 0);
  t.mock.timers.tick(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(restarted.sent.length, 1);
  assert.equal(restarted.ctx.reminders.store.data.reminders.length, 0);
});
