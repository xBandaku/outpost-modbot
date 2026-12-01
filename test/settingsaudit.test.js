import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { Settings } from '../src/settings.js';
import { setupSettingsAudit, showValue } from '../src/features/settingsaudit.js';

function world() {
  const dir = mkdtempSync(join(tmpdir(), 'modbot-sa-'));
  const logged = [];
  const guild = { id: 'g', name: 'Example' };
  const client = { on() {}, guilds: new Map([['g', guild]]) };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'mod-log' } }, dataDir: dir });
  ctx.withGuild = (g, fn) => fn();
  ctx.log = async (g, ch, card) => { logged.push({ ch, card: card.toJSON?.() ?? card }); };
  ctx.settings = new Settings({ prefix: '!', channels: { modLog: 'logs' }, freeGames: { enabled: true } }, join(dir, 'settings.json'));
  setupSettingsAudit(ctx);
  return { ctx, logged, guild };
}

test('every change is recorded with who/where/old/new and posted to the mod log; no-ops are skipped', () => {
  const w = world();
  w.ctx.settings.set('g', 'channels.modLog', 'mod-log', { by: 'u1', source: '!set' });
  w.ctx.settings.set('g', 'channels.modLog', 'mod-log', { by: 'u1', source: '!set' }); // no change
  w.ctx.settings.set('g', 'freeGames.enabled', false, { by: 'u2', source: 'dashboard' });
  w.ctx.settings.reset('g', 'freeGames.enabled', { by: 'u2', source: 'dashboard' });
  const rows = w.ctx.settingsAudit.list('g');
  assert.equal(rows.length, 3);
  assert.deepEqual([rows[2].setting, rows[2].old, rows[2].value, rows[2].by, rows[2].source], ['modlog', 'logs', 'mod-log', 'u1', '!set']);
  assert.deepEqual([rows[1].setting, rows[1].value, rows[1].source], ['freegameson', false, 'dashboard']);
  assert.equal(rows[0].reset, true);
  assert.equal(rows[0].value, true);
  assert.equal(w.logged.length, 3);
  assert.match(w.logged[0].card.description ?? JSON.stringify(w.logged[0].card), /modlog/);
  assert.equal(w.ctx.settingsAudit.list('other').length, 0, 'per server');
});

test('!settingslog lists the latest changes; values display readably', async () => {
  const w = world();
  w.ctx.settings.set('g', 'prefix', '?', { by: 'u1', source: '!autosetup' });
  const out = [];
  await w.ctx.commands.get('settingslog').run({ guild: w.guild, args: [], message: { reply: async (t) => out.push(t) } });
  assert.match(out[0], /Last 1 settings changes[\s\S]*`prefix` ! → \*\*\?\*\* · <@u1> via !autosetup/);
  assert.deepEqual([showValue(true), showValue([]), showValue(null), showValue(['a', 'b'])], ['on', '(none)', '(not set)', 'a, b']);
});
