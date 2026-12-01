import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags as P } from '@fluxerjs/core';
import { createContext } from '../src/context.js';

const member = (id, perms = [], guildOwner = 'owner') => ({
  id, user: { id, username: id }, guild: { ownerId: guildOwner },
  permissions: { has: (bit) => perms.includes(bit) }, roles: { cache: new Map() },
});

function makeCtx(botOwners) {
  return createContext({ client: { on() {}, guilds: new Map() }, config: { prefix: '!', roles: { exempt: [] }, channels: {}, botOwners }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-owner-')) });
}

test('bot owners outrank every permission; owner-only commands are theirs alone', () => {
  const ctx = makeCtx(['11111']);
  const owner = member('11111');                 // no server permissions at all
  const admin = member('22222', [P.ManageGuild, P.Administrator]);
  const ownerOnly = { perm: 'owner' };
  const staffCmd = { perm: P.BanMembers };

  assert.equal(ctx.canUse(owner, staffCmd), true, 'owner can use staff commands without the permission');
  assert.equal(ctx.canUse(owner, ownerOnly), true);
  assert.equal(ctx.canUse(admin, ownerOnly), false, 'not even an admin can use owner-only commands');
  assert.equal(ctx.canUse(admin, staffCmd), false, 'admin without Ban Members still needs it');
  assert.equal(ctx.hasPerm(owner, P.ManageGuild), true);
  assert.equal(ctx.isExempt(owner), true, 'automod skips bot owners');
  assert.equal(ctx.isBotOwner('11111'), true);
  assert.equal(ctx.isBotOwner(member('33333')), false);
});

test('BOT_OWNER_IDS from .env works; with no bot owners, owner-only falls back to the server owner', () => {
  const before = process.env.BOT_OWNER_IDS;
  try {
    process.env.BOT_OWNER_IDS = ' 44444, 55555 ';
    const ctx = makeCtx(undefined);
    assert.equal(ctx.canUse(member('55555'), { perm: 'owner' }), true);

    delete process.env.BOT_OWNER_IDS;
    const fresh = makeCtx(undefined);
    assert.equal(fresh.canUse(member('owner'), { perm: 'owner' }), true, 'server owner, since no bot owner is set');
    assert.equal(fresh.canUse(member('66666', [P.Administrator]), { perm: 'owner' }), false);
  } finally {
    if (before === undefined) delete process.env.BOT_OWNER_IDS; else process.env.BOT_OWNER_IDS = before;
  }
});
