import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags as P } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupLfg, findGameRole, gameRoles } from '../src/features/lfg.js';

const ROLES = ['⚒️ Haven Master', '🛡️ Warden', '🦋 Once Human', '🧭 Windrose', '🌿 Palworld', '🏜️ Dune: Awakening', '🦖 ARK', '🐕 WARDOGS — HellHounds', '🔔 Maintenance Alerts', '@everyone']
  .map((name, i) => ({ id: `r${i}`, name, _permissions: i < 2 ? String(P.ManageMessages) : '0' }));

test('findGameRole matches emoji role names loosely', () => {
  assert.equal(findGameRole(ROLES, 'ark').name, '🦖 ARK');
  assert.equal(findGameRole(ROLES, 'dune').name, '🏜️ Dune: Awakening');
  assert.equal(findGameRole(ROLES, 'once human').name, '🦋 Once Human');
  assert.equal(findGameRole(ROLES, 'PALWORLD').name, '🌿 Palworld');
  assert.equal(findGameRole(ROLES, 'minecraft'), null);
  assert.equal(findGameRole(ROLES, 'warden', ['🛡️ Warden']), null, 'staff roles are never pinged');
});

function world({ forum = true } = {}) {
  const calls = [];
  const roles = new Map(ROLES.map((r) => [r.id, r]));
  const guild = { id: 'g', roles, channels: { find: (fn) => [{ id: 'lfg', name: 'looking-for-group', type: forum ? 15 : 0 }].find(fn) } };
  const client = {
    on() {}, guilds: new Map([['g', guild]]),
    rest: { post: async (route, o) => { calls.push(['post', route, o.body]); return { id: 'thread1', message: { id: 'first1' } }; }, put: async (route) => { calls.push(['put', route]); } },
    channels: { send: async (id, body) => { calls.push(['send', id, body]); return { id: 'msg1', react: async (e) => calls.push(['react', e]) }; } },
  };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [], staff: ['🛡️ Warden'] }, channels: {} }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-lfg-')) });
  setupLfg(ctx);
  const run = async (args, user = 'u1') => {
    const out = [];
    await ctx.commands.get('lfg').run({ guild, args, moderator: { guild: { ownerId: 'o' }, id: user, permissions: { has: () => false }, roles: { cache: new Map() } }, message: { author: { id: user, username: 'sam' }, member: { displayName: 'Sam' }, reply: async (t) => out.push(t) } });
    return out[0];
  };
  return { calls, run };
}

test('!lfg creates a forum post that pings the game role, with ✋ to join, and a 10 minute cooldown', async () => {
  const w = world();
  assert.match(await w.run(['ark', '3', 'boss', 'run', '@everyone']), /Posted and pinged \*\*🦖 ARK\*\*: https:\/\/outpost\.unknowngamer\.dev\/channels\/g\/thread1/);
  const [, route, body] = w.calls[0];
  assert.equal(route, '/channels/lfg/threads');
  assert.equal(body.name, '🎮 ARK · 3 more · Sam');
  assert.match(body.message.content, /^<@&r6> \*\*Sam\*\* is looking for \*\*3\*\* more to play \*\*ARK\*\*\.\n> boss run @\u200beveryone/);
  assert.deepEqual(body.message.allowed_mentions, { parse: [], users: ['u1'], roles: ['r6'] });
  assert.match(w.calls[1][1], /\/channels\/thread1\/messages\/first1\/reactions\/%E2%9C%8B\/@me/);
  assert.match(await w.run(['dune']), /another LFG in 10 min/);
  assert.match(await w.run(['once', 'human', '2'], 'u2'), /pinged \*\*🦋 Once Human\*\*/);
  assert.match(await w.run(['minecraft'], 'u3'), /^🎮 Posted: /, 'unknown game: posts without a ping');
});

test('!lfg in a plain text channel sends a message; !lfg alone lists game roles but not staff/alerts', async () => {
  const w = world({ forum: false });
  await w.run(['palworld']);
  assert.equal(w.calls[0][0], 'send');
  assert.deepEqual(w.calls[1], ['react', '✋']);
  const help = await w.run([]);
  assert.match(help, /Games with a role to ping: 🦋 Once Human, 🧭 Windrose, 🌿 Palworld, 🏜️ Dune: Awakening, 🦖 ARK, 🐕 WARDOGS — HellHounds/);
  assert.doesNotMatch(help, /Warden|Maintenance/);
});

test('gameRoles skips notification and member roles but keeps real games', () => {
  const names = ['Muted', 'Member', 'Trusted', 'Twitch Ping', 'Free Games', 'Giveaways', 'Server Updates', 'Polls', 'ARK', 'Modern Warfare', 'Robocraft'];
  const roles = names.map((name, i) => ({ id: String(i), name, _permissions: '0' }));
  assert.deepEqual(gameRoles(roles).map((r) => r.name), ['ARK', 'Modern Warfare', 'Robocraft']);
  assert.equal(findGameRole(roles, 'polls'), null);
  assert.equal(findGameRole(roles, 'muted'), null);
});
