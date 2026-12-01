import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { setupModeration } from '../src/features/moderation.js';

const MUTED = { id: 'mutedRole', name: 'Muted', position: 1 };

function world() {
  const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
  config.ai = { enabled: false };
  config.automod.linkScan = { enabled: false };
  const handlers = new Map();
  const cards = [];
  const channels = [{ id: 'am', name: config.channels.automodLog }, { id: 'logs', name: config.channels.modLog }];
  const guild = {
    id: 'g', name: 'Test Server',
    roles: { find: (fn) => [MUTED].find(fn) },
    channels: { find: (fn) => channels.find(fn), get: () => null },
    members: { get: () => null, resolve: async () => null },
  };
  const client = {
    on: (e, fn) => handlers.set(e, [...(handlers.get(e) ?? []), fn]),
    user: { id: 'bot' }, guilds: new Map([['g', guild]]),
    users: { resolve: async () => null },
    channels: { send: async (id, p) => { cards.push({ id, title: p.embeds?.[0]?.data?.title, text: p.embeds?.[0]?.data?.description }); return { id: 'x' }; } },
  };
  const dataDir = mkdtempSync(join(tmpdir(), 'modbot-'));
  const ctx = createContext({ client, config, dataDir });
  setupModeration(ctx);
  const fire = async (event, member) => { for (const h of handlers.get(event) ?? []) await h(member); };
  const member = ({ roles = [], timeoutUntil = null } = {}) => {
    const done = [];
    return {
      id: '30000', guild, user: { id: '30000', username: 'evader' },
      communicationDisabledUntil: timeoutUntil ? new Date(timeoutUntil) : null,
      roles: { cache: new Map(roles.map((r) => [r.id, r])), add: async (id) => done.push(`role ${id}`), has: () => false, remove: async () => {} },
      timeout: async (ms) => done.push(`timeout ${Math.round(ms / 60e3)}m`),
      done,
    };
  };
  return { fire, member, cards, dataDir };
}

test('a hand-given Muted role comes back after leaving and rejoining', async () => {
  const w = world();
  await w.fire('guildMemberRemove', w.member({ roles: [MUTED] }));
  const back = w.member();
  await w.fire('guildMemberAdd', back);
  assert.deepEqual(back.done, ['role mutedRole']);
  const card = w.cards.find((c) => /Mute evasion blocked/.test(c.title ?? ''));
  assert.ok(card, 'logged');
  assert.match(card.text, /until unmuted/);
});

test('a timeout is re-applied for the time that was left', async () => {
  const w = world();
  await w.fire('guildMemberRemove', w.member({ timeoutUntil: Date.now() + 30 * 60e3 }));
  const back = w.member();
  await w.fire('guildMemberAdd', back);
  assert.deepEqual(back.done, ['timeout 30m']);
});

test('nothing is re-applied when the punishment ran out, or the server kept it anyway', async () => {
  const w = world();
  // Timeout that the server itself carried over on rejoin: leave it alone.
  const end = Date.now() + 20 * 60e3;
  await w.fire('guildMemberRemove', w.member({ timeoutUntil: end }));
  const kept = w.member({ timeoutUntil: end });
  await w.fire('guildMemberAdd', kept);
  assert.deepEqual(kept.done, []);
  // Someone with a clean record just rejoining.
  const clean = w.member();
  await w.fire('guildMemberAdd', clean);
  assert.deepEqual(clean.done, []);
  assert.ok(!w.cards.some((c) => /Mute evasion/.test(c.title ?? '')));
});

test('mute records survive a bot restart', async () => {
  const w = world();
  await w.fire('guildMemberRemove', w.member({ roles: [MUTED], timeoutUntil: Date.now() + 60 * 60e3 }));
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(w.dataDir, 'mutes.json'), 'utf8'))), ['g:30000']);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(w.dataDir, 'evasion.json'), 'utf8'))), ['g:30000']);
});

test('a mute given by hand is still restored when Outpost only sends a partial member on leave', async () => {
  const w = world();
  // Muted by hand while here: Outpost sends a member update with the Muted role.
  await w.fire('guildMemberUpdate', w.member({ roles: [MUTED] }));
  // They leave, and the leave event carries no roles at all.
  await w.fire('guildMemberRemove', { id: '30000', partial: true, guild: w.member().guild, user: { id: '30000' } });
  const back = w.member();
  await w.fire('guildMemberAdd', back);
  assert.deepEqual(back.done, ['role mutedRole']);
});

test('removing the Muted role by hand clears the record, so rejoining is clean', async () => {
  const w = world();
  await w.fire('guildMemberUpdate', w.member({ roles: [MUTED] }));
  await w.fire('guildMemberUpdate', w.member({ roles: [] }));
  await w.fire('guildMemberRemove', w.member());
  const back = w.member();
  await w.fire('guildMemberAdd', back);
  assert.deepEqual(back.done, []);
});
