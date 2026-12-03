import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { createContext } from '../src/context.js';
import { Settings } from '../src/settings.js';
import { setupSettingsAudit } from '../src/features/settingsaudit.js';
import { setupRss } from '../src/features/rss.js';
import { setupVoice } from '../src/features/voice.js';
import { setupPolls } from '../src/features/poll.js';
import { ChannelType } from '@fluxerjs/core';
import { createDashboard } from '../src/dashboard/server.js';
import { createOAuth } from '../src/dashboard/oauth.js';
import { sessionSecret, setupDashboard } from '../src/features/dashboard.js';
import { html, raw } from '../src/dashboard/html.js';
import { md } from '../src/dashboard/views.js';

const coll = (items) => Object.assign(new Map(items.map((i) => [i.id, i])), { find(fn) { return [...this.values()].find(fn); } });

function mkGuild(id, name, { manage }) {
  return {
    id, name, ownerId: 'owner', memberCount: 3,
    channels: coll([{ id: '11', name: 'logs', type: 0 }, { id: '12', name: 'mod-log', type: 0 }, { id: '13', name: 'free-games', type: 0 }, { id: '14', name: 'voice', type: 2 }]),
    roles: coll([{ id, name: '@everyone' }, { id: '21', name: 'Admin', position: 3 }, { id: '22', name: 'Member', position: 1 }]),
    members: Object.assign(new Map(), { fetch: async (uid) => ({ permissions: { has: () => manage(uid) } }) }),
  };
}

async function world({ limits } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'modbot-dash-'));
  const guilds = [mkGuild('100', 'Example <script>alert(1)</script>', { manage: (u) => u === 'u1' }), mkGuild('200', 'Other', { manage: () => false })];
  const client = { on() {}, guilds: new Map(guilds.map((g) => [g.id, g])) };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: { modLog: 'logs' } }, dataDir: dir });
  ctx.withGuild = (g, fn) => fn();
  ctx.log = async () => {};
  ctx.settings = new Settings({ prefix: '!', channels: { modLog: 'logs' }, automod: { enabled: true, maxMentions: 5 }, freeGames: { enabled: true, stores: ['epic'] } }, join(dir, 'settings.json'));
  ctx.cases = { file: { data: { cases: [{ id: 1, guildId: '100', userId: '9', moderatorId: 'u1', type: 'warn', reason: 'spam <b>x</b>', at: new Date().toISOString() }] } } };
  setupSettingsAudit(ctx);
  // Fake Outpost OAuth API
  const tokenCalls = [];
  const api = createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/v1/oauth2/token') { tokenCalls.push(new URLSearchParams(body)); return res.end(JSON.stringify({ access_token: 'AT', token_type: 'Bearer' })); }
      if (req.headers.authorization !== 'Bearer AT') { res.statusCode = 401; return res.end('{}'); }
      if (req.url === '/api/v1/users/@me') return res.end(JSON.stringify({ id: 'u1', username: 'alice', global_name: 'Alicn' }));
      if (req.url === '/api/v1/users/@me/guilds') return res.end(JSON.stringify([{ id: '100', permissions: '0' }, { id: '200', permissions: '0' }, { id: '300' }]));
      if (req.url === '/api/v1/oauth2/token/revoke') return res.end('{}');
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const apiBase = `http://127.0.0.1:${api.address().port}`;
  const oauth = createOAuth({ clientId: '1577315444451180544', clientSecret: 'shh', redirectUri: 'https://headbot.example/auth/callback', webUrl: 'https://outpost.example', apiUrl: `${apiBase}/api/v1` });
  const dash = createDashboard({ ctx, oauth, secret: 'test-secret', publicUrl: 'https://headbot.example', version: 'v1.2.0', limits });
  const srv = createServer((q, s) => dash.handle(q, s));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const jar = {};
  const req = async (path, { method = 'GET', form, headers = {} } = {}) => {
    const res = await fetch(base + path, { method, redirect: 'manual', headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...headers }, body: form ? new URLSearchParams(form).toString() : undefined });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { status: res.status, location: res.headers.get('location'), headers: res.headers, text: await res.text() };
  };
  async function signIn() {
    const r = await req('/login');
    const state = new URL(r.location).searchParams.get('state');
    return req(`/auth/callback?code=CODE&state=${state}`);
  }
  const close = () => { srv.close(); api.close(); };
  return { ctx, req, signIn, jar, tokenCalls, close, dash, guilds };
}
const csrfOf = (text) => /name="csrf" value="([^"]+)"/.exec(text)[1];

test('overview marks disabled modules and keeps filtered cards out of the grid', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  w.ctx.settings.set('100', 'aiChat.enabled', false);
  const page = await w.req('/g/100/');
  assert.match(page.text, /data-enabled="false"><div class="module-meta">[^\n]*<h3>AI chat<\/h3>/);
  const stylesheet = /href="(\/static\/app\.css\?v=[a-f0-9]+)"/.exec(page.text)[1];
  assert.equal((await w.req(stylesheet)).status, 200);
  assert.match((await w.req('/static/app.css')).text, /\.module-card\[hidden\]\s*\{\s*display:\s*none;/);
});

test('verification panel requires the reviewed channel and a safe member role', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  const [guild] = w.guilds;
  guild.ownerId = 'u1';
  const P = w.ctx.PermissionFlags;
  guild.roles.get('100').permissions = P.Administrator;
  guild.members.me = { id: 'bot', permissions: { has: () => true }, roles: { cache: new Map([['bot-role', { position: 10 }]]) } };
  w.ctx.settings.set('100', 'verification.enabled', true);
  w.ctx.settings.set('100', 'verification.channel', '11');
  w.ctx.settings.set('100', 'roles.member', 'Member');
  w.ctx.verificationPanelPreview = () => ({ message: 'React to verify', emoji: '✅' });
  const posts = [];
  w.ctx.postVerificationPanel = async (_guild, channel, role) => posts.push([channel, role]);
  const page = await w.req('/g/100/verification');
  assert.match(page.text, /Post panel in #logs/);
  const post = (channel) => w.req('/g/100/verification/panel', {
    method: 'POST', headers: { origin: 'https://headbot.example' },
    form: { csrf: csrfOf(page.text), channel, role: '22' },
  });
  assert.match(decodeURIComponent((await post('12')).location), /setup changed/);
  guild.roles.get('22').permissions = P.ManageRoles;
  assert.match(decodeURIComponent((await post('11')).location), /ordinary member role/);
  guild.roles.get('22').permissions = 0n;
  assert.match(decodeURIComponent((await post('11')).location), /panel posted in #logs/);
  assert.deepEqual(posts, [['11', '22']]);
});

test('dashboard poll validates options and publishes through the bot poll store', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  setupPolls(w.ctx);
  const [guild] = w.guilds;
  guild.ownerId = 'u1';
  const calls = [];
  const reactions = [];
  w.ctx.client.channels = { send: async (...args) => {
    calls.push(args);
    return { id: 'poll1', react: async (emoji) => reactions.push(emoji) };
  } };
  const page = await w.req('/g/100/events');
  assert.match(page.text, /Publish poll/);
  const post = (options) => w.req('/g/100/events/poll', {
    method: 'POST', headers: { origin: 'https://headbot.example' },
    form: [['csrf', csrfOf(page.text)], ['channel', '11'], ['question', 'A | B?'], ...options.map((value) => ['option', value])],
  });
  assert.match(decodeURIComponent((await post(['A'])).location), /at least two options/);
  assert.equal(calls.length, 0);
  assert.match(decodeURIComponent((await post(['A', 'B'])).location), /Poll published/);
  assert.equal(calls[0][0], '11');
  assert.deepEqual(calls[0][1].allowedMentions.parse, []);
  assert.equal(w.ctx.listPolls('100')[0].question, 'A | B?');
  assert.equal(reactions.length, 2);
});

test('temporary voice page creates a voice hub once after checking permissions', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  setupVoice(w.ctx);
  const [guild] = w.guilds;
  const P = w.ctx.PermissionFlags;
  guild.ownerId = 'u1';
  let allowed = false;
  guild.members.me = { permissions: { has: (flag) => flag === P.ManageChannels || allowed } };
  const created = [];
  guild.createChannel = async (options) => {
    created.push(options);
    const channel = { id: '18', ...options };
    guild.channels.set(channel.id, channel);
    return channel;
  };
  const page = await w.req('/g/100/voice');
  assert.match(page.text, /Create voice hub/);
  const post = () => w.req('/g/100/voice/hub', {
    method: 'POST', headers: { origin: 'https://headbot.example' }, form: { csrf: csrfOf(page.text) },
  });
  assert.match(decodeURIComponent((await post()).location), /Manage Channels and Move Members/);
  assert.equal(created.length, 0);
  allowed = true;
  assert.match(decodeURIComponent((await post()).location), /Created the voice hub/);
  assert.match(decodeURIComponent((await post()).location), /Voice hub already exists/);
  assert.equal(created.length, 1);
  assert.equal(created[0].type, ChannelType.GuildVoice);
  assert.doesNotMatch((await w.req('/g/100/voice')).text, /Create voice hub/);
});

test('RSS check uses feed URL validation and previews an entry without subscribing or posting', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  const page = await w.req('/g/100/rss');
  assert.match(page.text, /Check feed/);
  const requests = [];
  setupRss(w.ctx, {
    check: async (url) => url === 'https://example.com/news.xml' ? null : 'Feed address blocked',
    fetchFn: async (url) => {
      requests.push(url);
      return new Response('<rss><channel><title>Outpost news</title><item><title>Server update</title><guid>1</guid></item></channel></rss>');
    },
  });
  const check = (url) => w.req('/g/100/rss/inspect', {
    method: 'POST', headers: { origin: 'https://headbot.example' },
    form: { csrf: csrfOf(page.text), url },
  });
  const denied = await check('https://example.com/blocked');
  assert.equal(denied.status, 400);
  assert.deepEqual(JSON.parse(denied.text), { error: 'Feed address blocked' });
  const result = await check('https://example.com/news.xml');
  assert.equal(result.status, 200);
  assert.match(result.headers.get('content-type'), /^application\/json/);
  assert.deepEqual(JSON.parse(result.text), { title: 'Outpost news', latest: 'Server update' });
  assert.deepEqual(requests, ['https://example.com/news.xml']);
  assert.deepEqual(w.ctx.rss.feedsOf('100'), []);
  assert.deepEqual(w.ctx.rss.store.data.history, []);
});

test('dashboard setting rows display readable labels and retain their submitted keys', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  const page = await w.req('/g/100/freegames');
  assert.match(page.text, /name="key" value="freegameson"/);
  assert.match(page.text, /class="k">Free game alerts /);
  assert.match(page.text, /class="k">Alert ping role /);
  assert.match(page.text, /class="k">Stores to follow</);
  assert.doesNotMatch(page.text, /class="k">freegames/);
});

test('moderation sections render settings, same-server activity, and commands', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  w.ctx.cases.file.data.cases.push({ id: 2, guildId: '200', type: 'warn', reason: 'Other server' });
  w.ctx.commands.set('warn', { name: 'warn', usage: 'warn @user reason', description: 'Warn a member' });
  w.ctx.settings.set('100', 'prefix', '?');
  const settings = await w.req('/g/100/moderation');
  assert.match(settings.text, /section=settings" aria-current="page"/);
  assert.match(settings.text, /Raid and account protection/);
  const activity = await w.req('/g/100/moderation?section=activity');
  assert.match(activity.text, /section=activity" aria-current="page"/);
  assert.match(activity.text, /spam &lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(activity.text, /Other server/);
  const commands = await w.req('/g/100/moderation?section=commands');
  assert.match(commands.text, /\?warn @user reason/);
  assert.match(commands.text, /data-copy-command/);
});

test('ticket wizard checks channel permissions and sends selected roles and categories', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  const [guild] = w.guilds;
  const P = w.ctx.PermissionFlags;
  guild.ownerId = 'u1';
  guild.members.fetch = async () => ({ id: 'u1' });
  guild.members.me = { id: 'bot', roles: { cache: new Map() } };
  guild.roles.get(guild.id).permissions = P.ViewChannel;
  w.ctx.settings.set('100', 'tickets.enabled', true);
  w.ctx.ticketPanelCategories = () => [{ emoji: '📩', name: 'General' }];
  const sent = [];
  w.ctx.postTicketPanel = async (panel) => sent.push(panel);
  const page = await w.req('/g/100/tickets');
  assert.match(page.text, /Review panel/);
  const post = (role) => w.req('/g/100/tickets/panel', {
    method: 'POST', headers: { origin: 'https://headbot.example' },
    form: { csrf: csrfOf(page.text), channel: '11', staffRole: role, category: '📩' },
  });
  assert.match(decodeURIComponent((await post('21')).location), /bot needs permission/);
  guild.roles.get(guild.id).permissions |= P.SendMessages | P.EmbedLinks | P.AddReactions | P.ReadMessageHistory;
  assert.match(decodeURIComponent((await post('100')).location), /Choose staff roles/);
  assert.match(decodeURIComponent((await post('21')).location), /Ticket panel posted to|Ticket panel posted in/);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].roleIds, ['21']);
  assert.deepEqual(sent[0].categoryEmojis, ['📩']);
});

test('dashboard shows the resolved legacy channel and exposes goodbye text in settings', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  w.guilds[0].channels.get('11').name = '📋 Logs';
  const page = await w.req('/g/100/settings');
  assert.match(page.text, /id="setting-modlog"[^]*?<option value="11" selected>#📋 Logs<\/option>/);
  assert.match(page.text, /id="setting-goodbyemessage"/);
});

test('server status reposts to the current panel channel and validates destinations', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  w.guilds[0].channels.set('15', { id: '15', name: 'forum', type: 15 });
  let panel = { channelId: '13', messageId: '99' };
  const posted = [];
  w.ctx.serverStatus = {
    serversOf: () => [],
    panelOf: () => panel,
    options: () => ({ channel: '11' }),
    postPanel: async (_guild, channel) => posted.push(channel.id),
  };
  const page = await w.req('/g/100/status');
  assert.match(page.text, /Open the panel in #free-games/);
  assert.match(page.text, /<option value="13" selected>#free-games/);
  assert.doesNotMatch(page.text, /<option value="15"/);
  const send = (channel) => w.req('/g/100/status/panel', {
    method: 'POST', headers: { origin: 'https://headbot.example' },
    form: { csrf: csrfOf(page.text), channel },
  });
  for (const invalid of ['', '14', '15']) {
    assert.match(decodeURIComponent((await send(invalid)).location), /err=pick a text channel/);
  }
  assert.match(decodeURIComponent((await send('13')).location), /ok=Panel posted in #free-games/);
  assert.deepEqual(posted, ['13']);
  panel = { channelId: '98', messageId: '99' };
  const missing = await w.req('/g/100/status');
  assert.match(missing.text, /panel channel missing/);
  assert.match(missing.text, /<option value="11" selected>#logs/);
});

test('free games requires a postable role menu destination', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  w.guilds[0].channels.set('15', { id: '15', name: 'forum', type: 15 });
  const page = await w.req('/g/100/freegames');
  assert.match(page.text, /<select name="channel" required><option value="">Choose a channel<\/option>/);
  const result = await w.req('/g/100/freegames/rolemenu', {
    method: 'POST', headers: { origin: 'https://headbot.example' }, form: { csrf: csrfOf(page.text), channel: '15' },
  });
  assert.match(decodeURIComponent(result.location), /err=pick a text channel/);
});

test('welcome dashboard saves goodbye text and posts a sample without mentions', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  const [guild] = w.guilds;
  guild.ownerId = 'u1';
  const page = await w.req('/g/100/welcome');
  assert.equal(page.status, 200);
  assert.match(page.text, /Goodbye message/);
  const headers = { origin: 'https://headbot.example' };
  const csrf = csrfOf(page.text);
  const save = await w.req('/g/100/settings?back=welcome', {
    method: 'POST', headers, form: { csrf, key: 'goodbyemessage', value: 'Bye {username}' },
  });
  assert.match(save.location, /^\/g\/100\/welcome\?ok=/);
  assert.equal(w.ctx.settings.for('100').goodbye.message, 'Bye {username}');
  const sent = [];
  w.ctx.client.channels = { send: async (...args) => sent.push(args) };
  const testPost = await w.req('/g/100/settings/test-channel?back=welcome', {
    method: 'POST', headers, form: { csrf, kind: 'goodbye', channel: '11', message: 'Bye {user}, @everyone' },
  });
  assert.match(testPost.location, /^\/g\/100\/welcome\?ok=/);
  assert.equal(sent[0][0], '11');
  assert.match(sent[0][1].content, /Bye @Sample member, @everyone/);
  assert.deepEqual(sent[0][1].allowedMentions.parse, []);
  assert.equal(w.ctx.settings.for('100').goodbye.message, 'Bye {username}');
});

test('channel test sends a fixed message only to an accessible text channel and leaves settings alone', async (t) => {
  const w = await world({ limits: { heavy: 2 } });
  t.after(w.close);
  await w.signIn();
  const [guild] = w.guilds;
  const P = w.ctx.PermissionFlags;
  const sent = [];
  let canPost = false;
  guild.members.fetch = async () => ({ permissions: { has: (permission) => permission === P.ManageGuild } });
  guild.roles.get(guild.id).permissions = P.ViewChannel;
  w.ctx.client.channels = { send: async (id, text) => {
    if (!canPost) throw new Error('Missing permissions');
    sent.push([id, text]);
  } };
  const page = await w.req('/g/100/settings');
  assert.match(page.text, /Send test message/);
  const send = (channel) => w.req('/g/100/settings/test-channel', {
    method: 'POST', headers: { origin: 'https://headbot.example' },
    form: { csrf: csrfOf(page.text), channel, content: '@everyone' },
  });
  const settings = structuredClone(w.ctx.settings.for(guild.id));
  assert.match(decodeURIComponent((await send('14')).location), /Choose a text or announcement channel/);
  assert.match(decodeURIComponent((await send('11')).location), /permission to view and post/);
  assert.equal(sent.length, 0);
  guild.roles.get(guild.id).permissions |= P.SendMessages;
  assert.match(decodeURIComponent((await send('11')).location), /bot could not send/);
  canPost = true;
  assert.match(decodeURIComponent((await send('11')).location), /Test message sent to #logs/);
  assert.deepEqual(sent, [['11', 'Outpost Head Bot dashboard test. The bot can post in this channel.']]);
  assert.match(decodeURIComponent((await send('11')).location), /Too many channel tests/);
  assert.deepEqual(w.ctx.settings.for(guild.id), settings);
});

test('batch settings validate every edit, detect stale settings, and audit the saved batch', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  const page = await w.req('/g/100/settings');
  const edit = (key, value) => ({
    key,
    values: [value],
    revision: new RegExp(`name="key" value="${key}"><input type="hidden" name="revision" value="([^"]+)"`).exec(page.text)[1],
  });
  const submit = (edits) => w.req('/g/100/settings/batch', {
    method: 'POST', headers: { origin: 'https://headbot.example' },
    form: { csrf: csrfOf(page.text), edits: JSON.stringify(edits) },
  });
  const prefix = edit('prefix', '?');
  const mentions = edit('maxmentions', '8');
  const invalid = await submit([prefix, { ...mentions, values: ['invalid'] }]);
  assert.match(decodeURIComponent(invalid.location), /err=maxmentions/);
  assert.equal(new URL(invalid.location, 'https://headbot.example').searchParams.get('field'), 'maxmentions');
  assert.equal(w.ctx.settings.for('100').prefix, '!');
  const saved = await submit([prefix, mentions]);
  assert.match(decodeURIComponent(saved.location), /ok=Saved 2 settings/);
  assert.equal(w.ctx.settings.for('100').prefix, '?');
  assert.equal(w.ctx.settings.for('100').automod.maxMentions, 8);
  const audit = w.ctx.settingsAudit.list('100', 2);
  assert.equal(audit.length, 2);
  assert.ok(audit[0].batchId);
  assert.equal(audit[0].batchId, audit[1].batchId);
  assert.ok(audit.every((entry) => entry.by === 'u1' && entry.source === 'dashboard'));
  const stale = await submit([{ ...prefix, values: ['#'] }]);
  assert.match(decodeURIComponent(stale.location), /Conflict: prefix/);
  assert.equal(new URL(stale.location, 'https://headbot.example').searchParams.get('field'), 'prefix');
  assert.equal(w.ctx.settings.for('100').prefix, '?');
  w.guilds[0].members.fetch = async () => ({ permissions: { has: () => false } });
  const denied = await submit([prefix]);
  assert.equal(denied.status, 403);
});

test('missing channel creation requires Manage Channels and saves a staff-only channel by ID', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  const [guild] = w.guilds;
  const P = w.ctx.PermissionFlags;
  guild.members.me = { id: 'bot', permissions: { has: () => true } };
  w.ctx.settings.set(guild.id, 'roles.staff', ['Admin']);
  let manageChannels = false;
  guild.members.fetch = async () => ({ permissions: { has: (permission) => permission === P.ManageGuild || manageChannels } });
  const created = [];
  guild.createChannel = async (options) => {
    created.push(options);
    const channel = { id: '17', name: options.name, type: options.type };
    guild.channels.set(channel.id, channel);
    return channel;
  };
  const page = await w.req('/g/100/settings');
  assert.match(page.text, /Create #automod-log/);
  const create = () => w.req('/g/100/settings', {
    method: 'POST', headers: { origin: 'https://headbot.example' },
    form: { csrf: csrfOf(page.text), key: 'automodlog', op: 'create-channel' },
  });
  assert.match(decodeURIComponent((await create()).location), /Manage.Channels/);
  assert.equal(created.length, 0);
  manageChannels = true;
  assert.match(decodeURIComponent((await create()).location), /staff-only/);
  assert.equal(w.ctx.settings.for(guild.id).channels.automodLog, '17');
  assert.deepEqual(created[0].permissionOverwrites.map(({ id, allow, deny }) => [id, !!allow?.includes(P.ViewChannel), !!deny?.includes(P.ViewChannel)]),
    [['100', false, true], ['21', true, false], ['bot', true, false]]);
  await create();
  assert.equal(created.length, 1);
});

test('an existing template channel can be reviewed and linked without creating a channel', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  const [guild] = w.guilds;
  guild.channels.set('17', { id: '17', name: 'automod-log', type: 0 });
  const page = await w.req('/g/100/settings');
  assert.match(page.text, /Link #automod-log/);
  assert.match(page.text, /Could not verify @everyone access/);
  const result = await w.req('/g/100/settings', {
    method: 'POST', headers: { origin: 'https://headbot.example' },
    form: { csrf: csrfOf(page.text), key: 'automodlog', op: 'link-channel' },
  });
  assert.match(decodeURIComponent(result.location), /Linked/);
  assert.equal(w.ctx.settings.for(guild.id).channels.automodLog, '17');
});

test('channel templates cover regular settings and append raid channels', async (t) => {
  const w = await world();
  t.after(w.close);
  await w.signIn();
  const [guild] = w.guilds;
  guild.ownerId = 'u1';
  guild.members.me = { id: 'bot', permissions: { has: () => true } };
  const created = [];
  guild.createChannel = async (options) => {
    const channel = { id: String(17 + created.length), name: options.name, type: options.type };
    created.push(options);
    guild.channels.set(channel.id, channel);
    return channel;
  };
  w.ctx.settings.set('100', 'raid.slowmodeChannels', ['11']);
  const page = await w.req('/g/100/settings');
  assert.match(page.text, /Create #welcome/);
  assert.match(page.text, /Create #log-voice/);
  assert.match(page.text, /Link #free-games/);
  const send = (key, back = '') => w.req('/g/100/settings' + back, {
    method: 'POST', headers: { origin: 'https://headbot.example' },
    form: { csrf: csrfOf(page.text), key, op: 'create-channel' },
  });
  assert.match(decodeURIComponent((await send('welcome', '?back=welcome')).location), /^\/g\/100\/welcome\?ok=Created #welcome/);
  assert.deepEqual(created[0].permissionOverwrites[0], { id: '100', type: 0, deny: [w.ctx.PermissionFlags.SendMessages] });
  assert.match(decodeURIComponent((await send('raidchannels')).location), /ok=Created #general-chat/);
  assert.deepEqual(w.ctx.settings.for('100').raid.slowmodeChannels, ['11', '18']);
  assert.deepEqual(created[1].permissionOverwrites.map(({ id }) => id), ['bot']);
});

test('sign-in: PKCE + state + client secret, then only manageable servers are listed', async (t) => {
  const w = await world(); t.after(w.close);
  const landing = await w.req('/');
  assert.match(landing.text, /Sign in with Outpost/);
  assert.match(landing.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(landing.headers.get('content-security-policy'), /font-src 'self'/);
  const stylesheet = await w.req('/static/app.css');
  for (const file of ['jetbrains-mono.ttf', 'jetbrains-mono-italic.ttf']) {
    const path = '/static/' + file;
    assert.ok(stylesheet.text.includes(path));
    const font = await w.req(path);
    assert.equal(font.status, 200);
    assert.equal(font.headers.get('content-type'), 'font/ttf');
    assert.equal(font.text.slice(0, 4), '\x00\x01\x00\x00');
  }
  assert.equal(landing.headers.get('x-frame-options'), 'DENY');
  assert.equal((await w.req('/g/100/settings')).location, '/', 'pages need a session');
  const login = await w.req('/login');
  const u = new URL(login.location);
  assert.equal(u.origin + u.pathname, 'https://outpost.example/oauth2/authorize');
  assert.deepEqual([u.searchParams.get('client_id'), u.searchParams.get('scope'), u.searchParams.get('code_challenge_method'), u.searchParams.get('redirect_uri')], ['1577315444451180544', 'identify guilds', 'S256', 'https://headbot.example/auth/callback']);
  assert.equal((await w.req('/auth/callback?code=x&state=forged')).status, 400, 'unknown state rejected');
  const cb = await w.req(`/auth/callback?code=CODE&state=${u.searchParams.get('state')}`);
  assert.equal(cb.status, 303);
  assert.match(cb.headers.getSetCookie().join(), /hb_sid=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Secure/);
  const tc = w.tokenCalls[0];
  assert.deepEqual([tc.get('grant_type'), tc.get('code'), tc.get('client_secret')], ['authorization_code', 'CODE', 'shh']);
  assert.ok(tc.get('code_verifier')?.length >= 43);
  assert.equal((await w.req(`/auth/callback?code=CODE&state=${u.searchParams.get('state')}`)).status, 400, 'state is single-use');
  const home = await w.req('/');
  assert.match(home.text, /Example &lt;script&gt;alert\(1\)&lt;\/script&gt;/, 'names are escaped');
  assert.doesNotMatch(home.text, /<script>/);
  assert.doesNotMatch(home.text, /Other/, 'no Manage Server there');
  assert.equal((await w.req('/g/200/settings')).status, 403);
  assert.equal((await w.req('/g/999/settings')).status, 403, 'bot not in that server');
});

test('editing settings: CSRF + origin checks, values validated, audit log records "dashboard"', async (t) => {
  const w = await world(); t.after(w.close);
  await w.signIn();
  const page = await w.req('/g/100/settings');
  assert.equal(page.status, 200);
  assert.match(page.text, /modlog[\s\S]*<option value="11" selected>#logs<\/option>/);
  assert.doesNotMatch(page.text, /#voice/, 'voice channels are not offered');
  const csrf = csrfOf(page.text);
  assert.equal((await w.req('/g/100/settings', { method: 'POST', form: { key: 'modlog', value: '12', op: 'save' } })).status, 403, 'no CSRF token');
  assert.equal((await w.req('/g/100/settings', { method: 'POST', form: { csrf, key: 'modlog', value: '12', op: 'save' }, headers: { origin: 'https://evil.example' } })).status, 403, 'cross-site');
  assert.equal((await w.req('/g/100/settings', { method: 'POST', form: { csrf, key: 'modlog', value: '12', op: 'save' }, headers: { origin: 'null', 'sec-fetch-site': 'cross-site' } })).status, 403, 'Origin null from another site');
  // Chrome sends "Origin: null" for the dashboard's own form posts; Sec-Fetch-Site says they're ours. This blocked every Save.
  assert.equal((await w.req('/g/100/settings', { method: 'POST', form: { csrf, key: 'modlog', value: '12', op: 'save' }, headers: { origin: 'null', 'sec-fetch-site': 'same-origin' } })).status, 303, 'own form, Origin null');
  const ok = await w.req('/g/100/settings', { method: 'POST', form: { csrf, key: 'modlog', value: '12', op: 'save' } });
  assert.equal(ok.status, 303);
  assert.match(decodeURIComponent(ok.location), /\/g\/100\/settings\?ok=Saved: modlog → mod-log/);
  assert.equal(w.ctx.settings.for('100').channels.modLog, '12');
  assert.equal(w.ctx.settings.for('200').channels.modLog, 'logs', 'other servers untouched');
  await w.req('/g/100/settings', { method: 'POST', form: { csrf, key: 'automod', value: 'off', op: 'save' } });
  assert.equal(w.ctx.settings.for('100').automod.enabled, false, 'unchecked switch = off');
  await w.req('/g/100/settings', { method: 'POST', form: [['csrf', csrf], ['key', 'automod'], ['value', 'off'], ['value', 'on'], ['op', 'save']] });
  assert.equal(w.ctx.settings.for('100').automod.enabled, true, 'checked switch = on');
  const bad = await w.req('/g/100/settings', { method: 'POST', form: { csrf, key: 'maxmentions', value: '-3', op: 'save' } });
  assert.match(decodeURIComponent(bad.location), /err=Give a number/);
  assert.match(decodeURIComponent((await w.req('/g/100/settings', { method: 'POST', form: { csrf, key: 'aichat', value: 'on', op: 'save' } })).location), /AI_CHAT_API_KEY/);
  assert.equal((await w.req('/g/200/settings', { method: 'POST', form: { csrf, key: 'modlog', value: '12', op: 'save' } })).status, 403, 'no permission there');
  await w.req('/g/100/settings', { method: 'POST', form: { csrf, key: 'modlog', op: 'reset' } });
  assert.equal(w.ctx.settings.for('100').channels.modLog, 'logs');
  const audit = w.ctx.settingsAudit.list('100');
  assert.deepEqual(audit.map((e) => [e.setting, e.source, e.by]).slice(0, 2), [['modlog', 'dashboard', 'u1'], ['automod', 'dashboard', 'u1']]);
  const auditPage = await w.req('/g/100/audit?q=moderation+log+channel&actor=Alicn');
  assert.match(auditPage.text, /<td>Alicn<\/td><td>dashboard<\/td>/);
  assert.match(auditPage.text, /Moderation log channel<\/td><td>#mod-log → <b>#logs<\/b>/);
  assert.doesNotMatch(auditPage.text, />Automod<\/td>/);
  const history = await w.req('/g/100/audit');
  assert.equal((history.text.match(/<thead>/g) ?? []).length, 1);
  assert.match(history.text, /Moderation log channel[\s\S]*Automod/);
  for (let i = 0; i < 200; i++) w.ctx.settingsAudit.store.data.entries.push({ ...audit[0], setting: 'prefix' });
  const older = await w.req('/g/100/audit?setting=modlog');
  assert.match(older.text, /Moderation log channel<\/td>/);
  const stores = await w.req('/g/100/freegames/stores', { method: 'POST', form: [['csrf', csrf], ['store', 'steam'], ['store', 'gog'], ['store', 'other'], ['store', 'toString'], ['store', 'evil']] });
  assert.equal(stores.status, 303);
  assert.deepEqual(w.ctx.settings.for('100').freeGames.stores, ['steam', 'gog', 'other']);
  assert.match((await w.req('/g/100/freegames')).text, /value="other" checked> Other PC store/);
});

test('every tab renders; cases are escaped; logout ends the session', async (t) => {
  const w = await world(); t.after(w.close);
  await w.signIn();
  w.ctx.settings.set('100', 'tickets.enabled', true);
  w.ctx.postTicketPanel = async () => {};
  w.ctx.ticketPanelCategories = () => [{ name: 'General', emoji: '📩' }];
  w.ctx.supportThreads = () => ({
    open: { guildId: '100', kind: 'ticket', category: 'Open example' },
    closed: { guildId: '100', kind: 'ticket', category: 'Closed example', closed: { at: Date.now() } },
  });
  w.ctx.voiceOverview = () => ({ hub: 'Create a room', name: "{user}'s room", graceMs: 5000, rooms: [] });
  w.ctx.levelLeaderboard = () => [];
  w.ctx.commands.set('warn', { name: 'warn', usage: 'warn @user reason' });
  const scripts = new Map();
  for (const tab of ['', 'settings', 'welcome', 'reactionroles', 'moderation', 'moderation?section=activity',
    'moderation?section=commands', 'verification', 'tickets', 'events', 'voice', 'levels', 'levels?section=activity',
    'levels?section=commands', 'freegames', 'rss', 'status', 'ai', 'digest', 'cases', 'logs', 'audit']) {
    const r = await w.req(`/g/100/${tab}`);
    assert.equal(r.status, 200, tab);
    const bundled = [];
    for (const [, path] of r.text.matchAll(/<script src="([^"]+)"/g)) {
      if (!scripts.has(path)) {
        const asset = await w.req(path);
        assert.equal(asset.status, 200, path);
        scripts.set(path, asset.text);
      }
      bundled.push(scripts.get(path));
    }
    assert.doesNotThrow(() => new Script(bundled.join('\n;\n')), tab || 'overview');
  }
  assert.equal((await w.req('/g/100/constructor')).status, 404);
  const tickets = await w.req('/g/100/tickets');
  assert.match(tickets.text, /Open example/);
  assert.doesNotMatch(tickets.text, /Closed example/);
  const cases = await w.req('/g/100/cases');
  assert.match(cases.text, /spam &lt;b&gt;x&lt;\/b&gt;/);
  const csrf = csrfOf(cases.text);
  assert.equal((await w.req('/logout', { method: 'POST', form: { csrf } })).status, 303);
  assert.equal((await w.req('/g/100/')).location, '/');
});

test('rate limits: requests per IP and changes per user', async (t) => {
  const w = await world({ limits: { post: 2, ip: 1000 } }); t.after(w.close);
  await w.signIn();
  const csrf = csrfOf((await w.req('/g/100/settings')).text);
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await w.req('/g/100/settings', { method: 'POST', form: { csrf, key: 'prefix', value: i % 2 ? '?' : '$', op: 'save' } })).status);
  assert.deepEqual(codes, [303, 303, 429]);
  const w2 = await world({ limits: { ip: 3 } }); t.after(w2.close);
  const s = [];
  for (let i = 0; i < 4; i++) s.push((await w2.req('/')).status);
  assert.deepEqual(s, [200, 200, 200, 429]);
});

test('helpers: escaping template, safe markdown, session key file is private', () => {
  assert.equal(String(html`<p>${'<img onerror=x>'}</p>${raw('<b>ok</b>')}`), '<p>&lt;img onerror=x&gt;</p><b>ok</b>');
  assert.equal(String(md('**hi** [x](javascript:alert(1)) [y](https://a.b/c)')), '<b>hi</b> [x](javascript:alert(1)) <a href="https://a.b/c" target="_blank" rel="noopener noreferrer">y</a>');
  const dir = mkdtempSync(join(tmpdir(), 'modbot-key-'));
  const k = sessionSecret(dir);
  assert.equal(sessionSecret(dir), k, 'kept across restarts');
  // Windows has no Unix file modes (chmod only toggles read-only), so this only means something elsewhere.
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'dashboard-secret.key')).mode & 0o777, 0o600);
});

test('Add-feed channel pickers: required placeholder, sensible preselection, server-side check', async (t) => {
  const w = await world(); t.after(w.close);
  await w.signIn();
  const page = await w.req('/g/100/rss');
  const selects = [...page.text.matchAll(/<select name="channel" required>([\s\S]*?)<\/select>/g)].map((m) => m[1]);
  assert.equal(selects.length, 2, 'both feed forms');
  for (const sel of selects) {
    assert.match(sel, /^<option value="" selected disabled>— choose a channel —<\/option>/, 'no fitting channel: placeholder, not the first channel alphabetically');
    assert.doesNotMatch(sel, /#voice/);
  }
  const g = w.guilds[0];
  g.channels.set('15', { id: '15', name: 'announcements', type: 0 });
  g.channels.set('16', { id: '16', name: 'patch-notes', type: 0 });
  const again = await w.req('/g/100/rss');
  const [add, preset] = [...again.text.matchAll(/<select name="channel" required>([\s\S]*?)<\/select>/g)].map((m) => m[1]);
  assert.match(add, /<option value="15" selected>#announcements<\/option>/);
  assert.match(preset, /<option value="16" selected>#patch-notes<\/option>/);
  assert.match(add, /<option value=""\s+disabled>— choose a channel —/);
  const csrf = /name="csrf" value="([^"]+)"/.exec(again.text)[1];
  const r = await w.req('/g/100/rss/add', { method: 'POST', form: { csrf, url: 'https://example.com/feed.xml', channel: '' } });
  assert.match(decodeURIComponent(r.location), /\/g\/100\/rss\?err=choose a channel for the feed/);
});

test('setupDashboard: .env overrides the shared config (public URL, host, port, client id)', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'modbot-dash-env-'));
  const ctx = { config: { dashboard: { enabled: true, publicUrl: 'https://vps.example', host: '0.0.0.0', clientId: 'vps-app' } },
    client: { user: { id: 'bot' }, on() {} }, appUrl: 'https://outpost.example', dataDir };
  const env = { DASHBOARD_PUBLIC_URL: 'http://localhost:8787/', DASHBOARD_HOST: '127.0.0.1', DASHBOARD_PORT: '0', DASHBOARD_CLIENT_ID: 'pc-app', DASHBOARD_CLIENT_SECRET: 's' };
  setupDashboard(ctx, { env, version: '1' });
  t.after(() => ctx.dashboard.server.close());
  await new Promise((r) => ctx.dashboard.server.listening ? r() : ctx.dashboard.server.once('listening', r));
  assert.equal(ctx.dashboard.publicUrl, 'http://localhost:8787');
  assert.equal(ctx.dashboard.server.address().address, '127.0.0.1');
  assert.match(ctx.dashboard.oauth.authorizeUrl?.('st', 'ch') ?? JSON.stringify(ctx.dashboard.oauth), /pc-app/);
});
