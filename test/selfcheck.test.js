import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PermissionFlags as P } from '@fluxerjs/core';
import { channelPermissions, missingPerms } from '../src/perms.js';
import { requiredChannels } from '../src/features/selfcheck.js';

const NEED = ['ViewChannel', 'SendMessages', 'EmbedLinks', 'AddReactions'];
const botRole = { id: 'bot', permissions: P.ViewChannel | P.SendMessages | P.EmbedLinks | P.AddReactions | P.ManageMessages };
const perms = (overwrites, roles = [botRole]) => channelPermissions({
  guildId: 'g', everyonePerms: 0n, memberRoles: roles, memberId: 'me', overwrites: new Map(Object.entries(overwrites)), adminBit: P.Administrator,
});

test('the #polls bug: @everyone denied Send and the bot had no override', () => {
  const p = perms({ g: { allow: 0n, deny: P.SendMessages } });
  assert.deepEqual(missingPerms(p, NEED, P), ['SendMessages']);
});

test('a Bot role override fixes it', () => {
  const p = perms({ g: { allow: 0n, deny: P.SendMessages }, bot: { allow: P.SendMessages, deny: 0n } });
  assert.deepEqual(missingPerms(p, NEED, P), []);
});

test('a member override wins over role overrides, and Administrator skips everything', () => {
  assert.deepEqual(missingPerms(perms({ me: { allow: 0n, deny: P.EmbedLinks } }), NEED, P), ['EmbedLinks']);
  const admin = { id: 'a', permissions: P.Administrator };
  assert.deepEqual(missingPerms(perms({ g: { allow: 0n, deny: P.ViewChannel | P.SendMessages } }, [admin]), NEED, P), []);
});

test('the channels checked come from config.json', () => {
  const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
  const need = requiredChannels(config);
  for (const name of ['logs', 'automod-log', 'message-log', 'modmail', 'starboard', 'polls', 'verify', 'tickets', 'hangout']) {
    assert.ok(need.has(name), `checks #${name}`);
  }
  assert.ok(need.get('polls').includes('AddReactions'));
});
