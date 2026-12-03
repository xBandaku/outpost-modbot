import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { queryA2S, parseA2SInfo, queryPalworld, queryTcp } from '../src/serverquery.js';
import { setupServerStatus, statusCard } from '../src/features/serverstatus.js';

function a2sReply({ name = 'Example ARK', map = 'TheIsland', players = 7, max = 70, version = '1.0.42' } = {}) {
  const s = (t) => Buffer.from(`${t}\0`, 'utf8');
  return Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0xff, 0x49, 17]), s(name), s(map), s('ark'), s('ARK'), Buffer.from([0, 0, players, max, 0, 100, 108, 0, 1]), s(version)]);
}

test('A2S query against a real UDP server, including the challenge step', async (t) => {
  const srv = dgram.createSocket('udp4');
  let asked = 0;
  srv.on('message', (msg, rinfo) => {
    asked++;
    if (msg.length === 25) srv.send(Buffer.from([0xff, 0xff, 0xff, 0xff, 0x41, 1, 2, 3, 4]), rinfo.port, rinfo.address); // challenge first
    else srv.send(a2sReply(), rinfo.port, rinfo.address);
  });
  await new Promise((r) => srv.bind(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const r = await queryA2S('127.0.0.1', srv.address().port);
  assert.equal(asked, 2);
  assert.equal(r.online, true);
  assert.deepEqual([r.name, r.map, r.players, r.maxPlayers, r.version], ['Example ARK', 'TheIsland', 7, 70, '1.0.42']);
  const dead = await queryA2S('127.0.0.1', 9, { timeoutMs: 300 });
  assert.equal(dead.online, false);
  assert.throws(() => parseA2SInfo(Buffer.from([1, 2, 3, 4, 5])), /not an A2S_INFO/);
});

test('Palworld REST check uses basic auth; TCP check sees closed ports', async (t) => {
  const seen = [];
  const http = createServer((req, res) => {
    seen.push([req.url, req.headers.authorization]);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url.endsWith('/info') ? { servername: 'Haven Pals', version: 'v0.6.1' } : { currentplayernum: 4, maxplayernum: 32 }));
  });
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  t.after(() => http.close());
  const r = await queryPalworld('127.0.0.1', http.address().port, { password: 'pw' });
  assert.deepEqual([r.online, r.name, r.players, r.maxPlayers, r.version], [true, 'Haven Pals', 4, 32, 'v0.6.1']);
  assert.equal(seen[0][1], `Basic ${Buffer.from('admin:pw').toString('base64')}`);
  assert.match((await queryPalworld('127.0.0.1', 1, {})).error, /PALWORLD_ADMIN_PASSWORD/);
  assert.equal((await queryTcp('127.0.0.1', http.address().port)).online, true);
  assert.equal((await queryTcp('127.0.0.1', 1, { timeoutMs: 500 })).online, false);
});

function world({ trusted = [] } = {}) {
  const calls = [];
  const guild = { id: 'g', name: 'Example Gaming', channels: Object.assign(new Map([['ss', { id: 'ss', name: 'server-status' }]]), { find: (fn) => [{ id: 'ss', name: 'server-status' }].find(fn) }) };
  const client = {
    on() {}, guilds: new Map([['g', guild]]),
    rest: { patch: async (route, o) => { calls.push(['patch', route, o.body]); } },
    channels: { send: async (id, body) => { calls.push(['send', id, body]); return { id: 'panel1' }; } },
  };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: {}, serverStatus: { trustedGuilds: trusted } }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-ss-')) });
  ctx.withGuild = (g2, fn) => fn();
  let online = true;
  const query = async () => (online ? { online: true, players: 5, maxPlayers: 70, map: 'TheIsland', version: '1.0', ping: 30 } : { online: false, error: 'timeout' });
  setupServerStatus(ctx, { query, resolve: async (h) => [{ address: h === 'ark.example' ? '203.0.113.5' : '10.0.0.2' }] });
  const run = async (args, staff = true) => { const out = []; await ctx.commands.get('status').run({ guild, args, moderator: { permissions: { has: () => staff } }, message: { author: { id: 'a' }, reply: async (t) => out.push(t) } }); return out[0]; };
  return { ctx, calls, run, guild, setOnline: (v) => { online = v; } };
}

test('overlapping reposts reuse the panel and moving removes its previous message', async () => {
  const { ctx, calls, guild } = world();
  const deleted = [];
  ctx.client.rest.delete = async (path) => deleted.push(path);
  const post = (id) => ctx.serverStatus.postPanel(guild, { id });
  await Promise.all([post('old'), post('old')]);
  assert.equal(calls.filter(([op]) => op === 'send').length, 1);
  await post('new');
  assert.deepEqual(deleted, ['/channels/old/messages/panel1']);
  assert.equal(ctx.serverStatus.panelOf(guild.id).channelId, 'new');
  ctx.client.channels.send = async () => { throw new Error('send failed'); };
  await assert.rejects(post('other'), /send failed/);
  assert.equal(ctx.serverStatus.panelOf(guild.id).channelId, 'new');
});

test('!status add/panel: the panel is edited in place, and only when something changed', async () => {
  const w = world();
  assert.match(await w.run(['add', 'ARK', 'PvE', 'a2s', 'ark.example:27015']), /Added \*\*ARK PvE\*\* \(#1, a2s ark\.example:27015\): 🟢 online, 5 players/);
  assert.match(await w.run(['add', 'Pals', 'a2s', '10.0.0.2:27015']), /private addresses are only allowed for trusted servers/);
  assert.match(await w.run(['add', 'x', 'a2s', 'h'], false), /Manage Server/);
  assert.match(await w.run(['panel']), /Status panel posted in <#ss>/);
  const panel = w.calls.find((c) => c[0] === 'send')[2].embeds[0].toJSON();
  assert.match(panel.title, /Example Gaming game servers/);
  assert.match(panel.fields[0].name, /🦖 ARK PvE/);
  assert.match(panel.fields[0].value, /🟢 \*\*Online\*\* · 30 ms\n👥 5\/70 players\n🗺️ TheIsland/);
  w.calls.length = 0;
  await w.ctx.serverStatus.tick();
  assert.equal(w.calls.filter((c) => c[0] === 'patch').length, 0, 'unchanged: no edit');
  w.setOnline(false);
  await w.ctx.serverStatus.tick();
  const patch = w.calls.find((c) => c[0] === 'patch');
  assert.equal(patch[1], '/channels/ss/messages/panel1');
  assert.match(patch[2].embeds[0].fields[0].value, /🔴 \*\*Offline\*\* · timeout\nsince <t:\d+:R>/);
  assert.match(await w.run(['remove', '1']), /Removed \*\*ARK PvE\*\*/);
});

test('trusted servers may use private addresses; card without servers explains how to add', async () => {
  const w = world({ trusted: ['g'] });
  assert.match(await w.run(['add', 'Pals', 'palworld', '10.0.0.2']), /#1, palworld 10\.0\.0\.2:8212/);
  const e = statusCard('X', [], {}).toJSON();
  assert.match(e.description, /No servers yet/);
});

test('monitoring starts after an empty polling cycle', async () => {
  const w = world();
  await w.ctx.serverStatus.tick();
  await w.run(['add', 'ARK', 'a2s', 'ark.example:27015']);
  await w.run(['panel']);
  w.calls.length = 0;
  w.setOnline(false);
  await w.ctx.serverStatus.tick();
  const patch = w.calls.find(([op]) => op === 'patch');
  assert.match(patch[2].embeds[0].fields[0].value, /Offline/);
});

test('concurrent additions respect the last game-server slot', async () => {
  const w = world();
  const api = w.ctx.serverStatus;
  const max = api.options().maxServers;
  const add = (i) => api.addServer(w.guild, { name: `Server ${i}`, type: 'a2s', address: 'ark.example:27015' });
  for (let i = 0; i < max - 1; i++) await add(i);
  const results = await Promise.allSettled([add(max), add(max + 1)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.match(results.find((r) => r.status === 'rejected').reason.message, /limit/);
  assert.equal(api.serversOf(w.guild.id).length, max);
});
