import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockBits, parseSlowmode, channelArg } from '../src/lockdown.js';
import { createContext } from '../src/context.js';
import { setupTools } from '../src/features/tools.js';

test('lockdown: denies the locked bits and keeps everything else', () => {
  const SEND = 1n << 11n, REACT = 1n << 6n, VIEW = 1n << 10n;
  const r = lockBits(SEND | VIEW, 0n, SEND | REACT);
  assert.equal(r.allow, VIEW, 'send removed from allow, view kept');
  assert.equal(r.deny, SEND | REACT);
});

test('slowmode: parses seconds, minutes, hours and off', () => {
  assert.equal(parseSlowmode('10s'), 10);
  assert.equal(parseSlowmode('5m'), 300);
  assert.equal(parseSlowmode('1h'), 3600);
  assert.equal(parseSlowmode('30'), 30);
  assert.equal(parseSlowmode('off'), 0);
  assert.equal(parseSlowmode('7h'), null, 'over the 6h maximum');
  assert.equal(parseSlowmode('fast'), null);
});

test('channel mention parsing', () => {
  assert.equal(channelArg('<#123>'), '123');
  assert.equal(channelArg('hangout'), null);
  assert.equal(channelArg(undefined), null);
});

test('!reload swaps config in place and refuses broken JSON', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'modbot-'));
  const configPath = join(dir, 'config.json');
  const config = { prefix: '!', roles: { exempt: [] }, channels: {} };
  writeFileSync(configPath, JSON.stringify({ ...config, prefix: '?' }));
  const ctx = createContext({ client: { on() {} }, config, dataDir: dir });
  setupTools(ctx, { configPath });
  const replies = [];
  const message = { reply: async (t) => replies.push(t) };
  await ctx.commands.get('reload').run({ message });
  assert.equal(config.prefix, '?', 'same object updated, so every feature sees it');
  writeFileSync(configPath, '{ broken');
  await ctx.commands.get('reload').run({ message });
  assert.equal(config.prefix, '?', 'unchanged after a bad file');
  assert.match(replies[1], /config\.json has an error/);
  for (const n of ['lockdown', 'unlock', 'slowmode']) assert.ok(ctx.commands.has(n));
});
