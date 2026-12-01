import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { setupSupport } from '../src/features/support.js';

const realConfig = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));

test('opening a ticket adds the pinged role and staff roles to the private thread, but not other members', async () => {
  const handlers = new Map();
  const added = [];
  const roles = [{ id: 'modRole', name: 'Moderator' }, { id: 'adminRole', name: 'Admin' }, { id: 'memberRole', name: 'Member' }];
  const m = (id, roleIds, bot = false) => ({ id, user: { id, bot }, roles: { cache: new Map(roleIds.map((r) => [r, {}])) } });
  const everyone = new Map([
    ['mod1', m('mod1', ['modRole', 'memberRole'])],
    ['admin1', m('admin1', ['adminRole'])],
    ['pleb', m('pleb', ['memberRole'])],
    ['otherbot', m('otherbot', ['modRole'], true)],
  ]);
  const thread = { id: 't1', members: { add: async (id) => added.push(id) } };
  const guild = {
    id: 'g', name: 'Test Server', channels: { find: () => null }, roles: { find: (fn) => roles.find(fn) },
    members: { get: () => null, fetch: async () => everyone },
  };
  const user = { id: 'opener', username: 'opener', bot: false, send: async () => {}, displayAvatarURL: () => null };
  const client = {
    on: (e, fn) => handlers.set(e, [...(handlers.get(e) ?? []), fn]),
    user: { id: 'bot', username: 'Outpost_Guard' }, guilds: new Map([['g', guild]]), users: { resolve: async () => user },
    channels: {
      send: async () => ({ id: 'x', react: async () => {} }),
      resolve: async () => ({ threads: { create: async () => thread } }),
      fetchMessage: async () => ({ removeReaction: async () => {} }),
    },
  };
  const config = { prefix: '!', roles: { exempt: [], staff: ['Admin', 'Moderator'] }, channels: {}, modmail: { enabled: true }, tickets: realConfig.tickets };
  const ctx = createContext({ client, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  setupSupport(ctx);
  await ctx.commands.get('ticketpanel').run({ message: { id: 'cmd', channelId: 'tickets', delete: async () => {} } });
  for (const h of handlers.get('messageReactionAdd')) await h({ emoji: { name: '❓' }, userId: 'opener', user, messageId: 'x', channelId: 'tickets', reaction: { guildId: 'g' } });
  assert.deepEqual(added.sort(), ['admin1', 'mod1', 'opener'].sort());
});
