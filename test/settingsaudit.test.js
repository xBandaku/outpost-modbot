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
  const chans = [{ id: '501', name: 'mod-log' }, { id: '502', name: 'suggestions' }];
  const guild = { id: 'g', name: 'Example', channels: { find: (fn) => chans.find(fn), get: (id) => chans.find((c) => c.id === id) }, roles: { find: () => null, get: () => null } };
  const client = { on() {}, guilds: new Map([['g', guild]]) };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'mod-log' } }, dataDir: dir });
  ctx.withGuild = (g, fn) => fn();
  ctx.log = async (g, ch, card) => { logged.push({ ch, card: card.toJSON?.() ?? card }); };
  ctx.settings = new Settings({ prefix: '!', channels: { modLog: 'logs' }, freeGames: { enabled: true } }, join(dir, 'settings.json'));
  setupSettingsAudit(ctx);
  return { ctx, logged, guild };
}

test('every change is recorded with who/where/old/new and posted to the mod log; no-ops are skipped', async () => {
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
  await new Promise((r) => setTimeout(r, 10));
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

test('the card explains the setting, links the channel, and says where the command was typed', async () => {
  const w = world();
  w.ctx.settings.set('g', 'suggestions.channel', 'suggestions', { by: 'u1', source: '!set', channelId: '777' });
  await new Promise((r) => setTimeout(r, 10));
  const card = w.logged[0].card;
  assert.match(card.description, /`suggestionschannel` changed: \(not set\) → <#502>/);
  assert.match(card.description, /What it does:\*\* where !suggest posts/);
  assert.match(card.description, /The bot can post in <#502>/);
  assert.deepEqual(card.fields.map((f) => [f.name, f.value]), [['By', '<@u1>'], ['Via', '!set'], ['Typed in', '<#777>']]);
  assert.match(card.footer.text, /User ID u1 · setting: suggestions\.channel/);
});

test('a channel setting pointing at a missing channel is flagged', async () => {
  const w = world();
  w.ctx.settings.set('g', 'suggestions.channel', 'nope', { by: 'u1', source: 'dashboard' });
  await new Promise((r) => setTimeout(r, 10));
  assert.match(w.logged[0].card.description, /\*\*nope\*\* \(no such channel\)/);
  assert.equal(w.logged[0].card.fields.find((f) => f.name === 'Via').value, 'Dashboard');
});

test('swapping a channel name for that same channel\'s ID posts no card and stays out of !settingslog', async () => {
  const w = world();
  w.ctx.settings.set('g', 'suggestions.channel', 'suggestions', { by: 'u1', source: '!set' });
  await new Promise((r) => setTimeout(r, 10));
  const before = w.logged.length;
  w.ctx.settings.set('g', 'suggestions.channel', '502', { by: 'u1', source: '!fixchannels' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(w.logged.length, before, 'no "Suggestions → Suggestions" card');
  assert.equal(w.ctx.settingsAudit.list('g').length, 1, 'the cosmetic swap is not listed as a change');
  assert.equal(w.ctx.settingsAudit.store.data.entries.at(-1).cosmetic, true, 'but it is still recorded');
  w.ctx.settings.set('g', 'suggestions.channel', '501', { by: 'u1', source: '!set' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(w.logged.length, before + 1, 'a real change to another channel still posts');
});

test('long before/after values stack on separate lines', async () => {
  const w = world();
  w.ctx.settings.set('g', 'prefix', 'x'.repeat(3), { by: 'u1', source: '!set' });
  w.ctx.settings.set('g', 'welcome.message', 'a'.repeat(60), { by: 'u1', source: '!set' });
  w.ctx.settings.set('g', 'welcome.message', 'b'.repeat(60), { by: 'u1', source: '!set' });
  await new Promise((r) => setTimeout(r, 10));
  const last = w.logged.at(-1).card.description ?? '';
  assert.match(last, /changed\n\*\*Before:\*\*/);
});
