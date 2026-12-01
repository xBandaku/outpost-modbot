import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nameKey, findAlt } from '../src/alts.js';
import { createContext } from '../src/context.js';
import { setupGuard } from '../src/features/guard.js';

test('nameKey strips numbers, symbols, look-alike letters and xX padding', () => {
  assert.equal(nameKey('xX_Sp4mmer99_Xx'), 'spammer');
  assert.equal(nameKey('Spammer_2'), 'spammer');
  assert.equal(nameKey('xavier'), 'xavier', 'a real leading x is kept');
});

test('findAlt: matches renamed alts, ignores short and different names', () => {
  const banned = [{ userId: 'b1', names: ['ToxicGamer'], at: 0 }, { userId: 'b2', names: ['bob'], at: 0 }];
  assert.equal(findAlt(['toxicgamer2'], banned).entry.userId, 'b1');
  assert.match(findAlt(['T0xicGamer'], banned).why, /same name/);
  assert.match(findAlt(['ToxicGamr'], banned).why, /1 letter different/);
  assert.equal(findAlt(['bob1'], banned), null, 'names under 4 letters are too common to compare');
  assert.equal(findAlt(['FriendlyBear'], banned), null);
  assert.equal(findAlt([null, undefined], banned), null);
});

function world({ cfg = {} } = {}) {
  const handlers = new Map();
  const logs = [];
  const edits = [];
  const hangout = { id: 'h', name: 'hangout', rateLimitPerUser: 0 };
  const memes = { id: 'm', name: 'memes', rateLimitPerUser: 5 };
  const chans = [hangout, memes, { id: 'am', name: 'automod-log' }];
  const guild = {
    id: 'g', channels: { find: (fn) => chans.find(fn), get: (id) => {
      const c = chans.find((x) => x.id === id);
      return c && { ...c, edit: async (o) => { edits.push([id, o.rateLimitPerUser]); c.rateLimitPerUser = o.rateLimitPerUser; } };
    } },
  };
  const client = {
    on: (e, fn) => handlers.set(e, [...(handlers.get(e) ?? []), fn]),
    user: { id: 'bot' }, guilds: new Map([['g', guild]]),
    channels: { send: async (id, p) => { logs.push(p.embeds[0].data?.title); return { id: 'log', react: async () => {} }; }, resolve: async () => null },
  };
  const config = { prefix: '!', roles: { exempt: [] }, channels: { automodLog: 'automod-log' }, raid: { slowmodeSeconds: 30, slowmodeMinutes: 10, slowmodeChannels: ['hangout', 'memes', 'nope'], ...cfg } };
  const dataDir = mkdtempSync(join(tmpdir(), 'modbot-'));
  const ctx = createContext({ client, config, dataDir });
  setupGuard(ctx);
  const fire = async (e, x) => { for (const h of handlers.get(e) ?? []) await h(x); };
  return { ctx, guild, fire, logs, edits, dataDir, hangout, memes };
}

test('a banned name, then a lookalike joining, posts a ban-evasion card', async () => {
  const w = world();
  await w.fire('guildBanAdd', { guildId: 'g', reason: 'raid', user: { id: '50001', username: 'RaidKing', bot: false } });
  await w.fire('guildMemberAdd', { id: '50002', guild: w.guild, user: { id: '50002', username: 'RaidKing_2' } });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(w.logs.some((t) => /Possible ban evasion/.test(t)));
  await w.fire('guildMemberAdd', { id: '50003', guild: w.guild, user: { id: '50003', username: 'NiceHuman' } });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(w.logs.filter((t) => /ban evasion/.test(t)).length, 1);
});

test('raid mode slows channels, remembers old values, and puts them back', async () => {
  const w = world();
  const line = await w.ctx.startRaidMode(w.guild);
  assert.match(line, /Raid mode on.*30s slowmode/);
  assert.deepEqual(w.edits, [['h', 30], ['m', 30]], 'missing channels are skipped');
  const saved = JSON.parse(readFileSync(join(w.dataDir, 'guard.json'), 'utf8')).raidModes.g;
  assert.deepEqual(saved.previous, { h: 0, m: 5 });
  assert.match(await w.ctx.startRaidMode(w.guild), /extended/, 'a second raid extends instead of overwriting old values');
  assert.equal(await w.ctx.endRaidMode('test'), true);
  assert.deepEqual(w.edits.slice(2), [['h', 0], ['m', 5]], 'old slowmode restored');
  assert.equal(await w.ctx.endRaidMode('again'), false);
});

test('raid mode with no channels configured does nothing', async () => {
  const w = world({ cfg: { slowmodeChannels: [] } });
  assert.equal(await w.ctx.startRaidMode(w.guild), null);
  assert.deepEqual(w.edits, []);
});

test('raid mode is per server: a raid in a second server is not merged into the first (bug fix)', async () => {
  const w = world();
  const chans2 = [{ id: 'h2', name: 'hangout', rateLimitPerUser: 0 }];
  const edits2 = [];
  const guild2 = { id: 'g2', channels: { find: (fn) => chans2.find(fn), get: (id) => {
    const c = chans2.find((x) => x.id === id);
    return c && { ...c, edit: async (o) => { edits2.push([id, o.rateLimitPerUser]); c.rateLimitPerUser = o.rateLimitPerUser; } };
  } } };
  w.ctx.client.guilds.set('g2', guild2);
  assert.match(await w.ctx.startRaidMode(w.guild), /Raid mode on/);
  assert.match(await w.ctx.startRaidMode(guild2), /Raid mode on/, 'second server gets its own raid mode, not "extended"');
  assert.deepEqual(edits2, [['h2', 30]]);
  assert.equal(await w.ctx.endRaidMode('x', 'g2'), true);
  assert.deepEqual(edits2, [['h2', 30], ['h2', 0]]);
  const saved = JSON.parse(readFileSync(join(w.dataDir, 'guard.json'), 'utf8')).raidModes;
  assert.ok(saved.g && !saved.g2, 'ending one server leaves the other running');
});

test('raid mode: an old single raidMode record is migrated on start', async () => {
  const { writeFileSync } = await import('node:fs');
  const dataDir = mkdtempSync(join(tmpdir(), 'modbot-'));
  writeFileSync(join(dataDir, 'guard.json'), JSON.stringify({ banned: [], raidMode: { guildId: 'g', until: Date.now() + 60e3, previous: { h: 0 } } }));
  const ctx = createContext({ client: { on() {}, guilds: new Map(), user: { id: 'bot' } }, config: { prefix: '!', roles: { exempt: [] }, channels: {}, raid: {} }, dataDir });
  setupGuard(ctx);
  const saved = JSON.parse(readFileSync(join(dataDir, 'guard.json'), 'utf8'));
  assert.equal(saved.raidMode, null);
  assert.deepEqual(saved.raidModes.g.previous, { h: 0 });
});
