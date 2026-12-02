import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';

const mk = (config = { channels: {} }) => createContext({ client: { on() {} }, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-ci-')) });

test('isChannelRef / inChannelList match a stored channel by ID or by older name', () => {
  const ctx = mk();
  const ch = { id: '123456789', name: 'Bot-Spam' };
  assert.equal(ctx.isChannelRef(ch, '123456789'), true, 'by ID');
  assert.equal(ctx.isChannelRef(ch, '<#123456789>'), true, 'by mention');
  assert.equal(ctx.isChannelRef(ch, 'bot-spam'), true, 'by name, any case');
  assert.equal(ctx.isChannelRef(ch, '999999999'), false);
  assert.equal(ctx.isChannelRef(ch, undefined), false);
  assert.equal(ctx.inChannelList(ch, ['general', '123456789']), true);
  assert.equal(ctx.inChannelList(ch, undefined), false);
});

test('channelLabel mentions a found channel, or a stale ID, and keeps a plain name as #name', () => {
  const ctx = mk();
  const guild = { channels: { get: (id) => (id === '123456789' ? { id, type: 0, name: 'logs' } : undefined), find: () => undefined } };
  assert.equal(ctx.channelLabel(guild, '123456789'), '<#123456789>');
  assert.equal(ctx.channelLabel(guild, '555555555'), '<#555555555>');
  assert.equal(ctx.channelLabel(guild, 'nope'), '#nope');
});
