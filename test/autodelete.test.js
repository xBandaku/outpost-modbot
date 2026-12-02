import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { Settings, SETTABLE, parseSetting } from '../src/settings.js';
import { setupAutoDeletePicker, CHOICES, describeSeconds } from '../src/features/autodelete.js';

test('auto-delete picker: shows the current choice; only the person who ran setup can pick; saves per server', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'modbot-ad-'));
  const settings = new Settings({ prefix: '!', roles: { exempt: [] }, channels: {}, autoDelete: { commandReplySeconds: 10, deleteCommand: true } }, join(dataDir, 'settings.json'));
  const sent = [];
  const reacts = [];
  const edits = [];
  const client = { on() {}, channels: { send: async (id, b) => { sent.push([id, b]); return { id: 'picker', react: async (e) => reacts.push(e) }; }, fetchMessage: async () => ({ edit: async (b) => edits.push(b) }) } };
  const ctx = createContext({ client, config: settings.proxy(), dataDir });
  ctx.settings = settings;
  setupAutoDeletePicker(ctx);

  await settings.run('g1', () => ctx.offerAutoDelete({ id: 'g1' }, 'c1', 'owner'));
  assert.deepEqual(reacts, CHOICES.map((c) => c.emoji));
  assert.match(JSON.stringify(sent[0][1]), /deleted after 10 seconds[\s\S]*1️⃣ 10 seconds ← current/);

  assert.equal(await ctx.pickAutoDelete({ messageId: 'picker', userId: 'someone', emoji: { name: '2️⃣' } }), null, 'not the person who ran setup');
  assert.equal(await ctx.pickAutoDelete({ messageId: 'picker', userId: 'owner', emoji: { name: '2⃣' } }), 30, 'works with or without the variation selector');
  assert.equal(settings.for('g1').autoDelete.commandReplySeconds, 30);
  assert.match(JSON.stringify(edits[0]), /now \*\*deleted after 30 seconds/);
  assert.equal(await ctx.pickAutoDelete({ messageId: 'picker', userId: 'owner', emoji: { name: '⏹️' } }), null, 'one pick per picker');
  assert.equal(settings.for('other').autoDelete.commandReplySeconds, 10, 'other servers keep the default');
});

test('autodelete settings: !set autodelete takes seconds; descriptions read well', () => {
  assert.deepEqual(parseSetting(SETTABLE.autodelete, '45', {}), { value: 45 });
  assert.deepEqual(parseSetting(SETTABLE.autodeletecommand, 'off', {}), { value: false });
  assert.equal(describeSeconds(0), 'kept (never deleted)');
  assert.equal(describeSeconds(60), 'deleted after 1 minute');
  assert.equal(describeSeconds(300), 'deleted after 5 minutes');
});
