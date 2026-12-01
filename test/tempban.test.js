import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { setupModeration } from '../src/features/moderation.js';
import { RecentRemovals } from '../src/removals.js';

function world({ dataDir = mkdtempSync(join(tmpdir(), 'modbot-')), unbanError = null } = {}) {
  const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
  config.ai = { enabled: false };
  config.automod.linkScan = { enabled: false };
  const handlers = new Map();
  const unbanned = [];
  const banned = [];
  const notified = [];
  const logs = { id: 'logs', name: config.channels.modLog };
  const guild = {
    id: 'g', name: 'Test Server', ownerId: 'owner',
    channels: { find: (fn) => [logs].find(fn), get: () => null },
    members: { get: () => null, me: {}, resolve: async () => null },
    unban: async (id) => { if (unbanError) throw new Error(unbanError); unbanned.push(id); },
  };
  const client = {
    on: (e, fn) => handlers.set(e, [...(handlers.get(e) ?? []), fn]),
    user: { id: 'bot' }, guilds: new Map([['g', guild]]),
    users: { resolve: async () => ({ send: async () => {} }) },
    channels: { send: async () => ({ id: 'x' }) },
  };
  const ctx = createContext({ client, config, dataDir });
  ctx.removals = new RecentRemovals();
  ctx.notifyBan = async (_u, _g, _r, length) => notified.push(length);
  setupModeration(ctx);
  const role = (position) => ({ cache: new Map([['r', { position }]]) });
  const target = { id: '40000', user: { username: 'troll' }, roles: role(1), bannable: true, ban: async (o) => banned.push(o.reason) };
  const mod = { id: 'mod', user: { username: 'Mod' }, roles: role(5), permissions: { has: () => true } };
  const run = async (name, args) => {
    const out = [];
    await ctx.commands.get(name).run({ message: { mentions: [], reply: async (t) => out.push(t) }, guild, moderator: mod, target, args });
    return out[0];
  };
  const ready = async () => { for (const h of handlers.get('ready') ?? []) await h(); };
  return { ctx, run, ready, unbanned, banned, notified, dataDir, guild };
}

const tempbans = (dir) => JSON.parse(readFileSync(join(dir, 'tempbans.json'), 'utf8'));

test('!ban with a duration is a temporary ban; without one it is permanent', async () => {
  const w = world();
  assert.match(await w.run('ban', ['<@40000>', '7d', 'raiding']), /for \*\*7d\*\*/);
  assert.deepEqual(w.notified, ['7d'], 'DM says how long');
  assert.match(w.banned[0], /raiding \(7d\)/);
  const until = tempbans(w.dataDir)['g:40000'];
  assert.ok(Math.abs(until - (Date.now() + 7 * 864e5)) < 5000);
  assert.equal(w.ctx.cases.get('g', 1).duration, '7d');

  const w2 = world();
  assert.match(await w2.run('ban', ['<@40000>', 'spam', 'bot']), /permanently/);
  assert.equal(w2.ctx.cases.get('g', 1).reason, 'spam bot', 'no duration: the whole thing is the reason');
  assert.equal(w2.ctx.cases.get('g', 1).duration, 'permanent');
});

test('a temporary ban that ended while the bot was off is lifted on startup', async () => {
  const w = world();
  await w.run('ban', ['<@40000>', '1d', 'x']);
  // Simulate a restart a few days later: same data folder, bot comes back after the ban should have ended.
  const raw = tempbans(w.dataDir);
  raw['g:40000'] = Date.now() - 1000;
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(w.dataDir, 'tempbans.json'), JSON.stringify(raw));
  const after = world({ dataDir: w.dataDir });
  await after.ready();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(after.unbanned, ['40000']);
  assert.deepEqual(tempbans(w.dataDir), {});
  assert.ok(after.ctx.cases.forUser('g', '40000').some((c) => c.type === 'unban' && c.reason === 'Temporary ban ended'));
});

test('!unban cancels the timer, and an already-lifted ban is just tidied up', async () => {
  const w = world();
  await w.run('ban', ['<@40000>', '3d', 'x']);
  await w.run('unban', ['40000']);
  assert.deepEqual(tempbans(w.dataDir), {});

  const gone = world({ unbanError: 'Unknown Ban' });
  await gone.run('ban', ['<@40000>', '1h', 'x']);
  await gone.ctx.expireTempBan(gone.guild, '40000');
  assert.deepEqual(tempbans(gone.dataDir), {});
});

test('durations over a year are refused, and !tempbans lists what is running', async () => {
  const w = world();
  assert.match(await w.run('ban', ['<@40000>', '400d', 'x']), /at most 365 days/);
  assert.equal(w.banned.length, 0);
  assert.match(await w.run('tempbans', []), /No temporary bans/);
  await w.run('ban', ['<@40000>', '2d', 'x']);
  assert.match(await w.run('tempbans', []), /<@40000> until .* \(1d|<@40000> until .* \(2d|<@40000> until/);
});
