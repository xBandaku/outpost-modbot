import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { Settings } from '../src/settings.js';
import { setupSettingsAudit } from '../src/features/settingsaudit.js';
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

test('sign-in: PKCE + state + client secret, then only manageable servers are listed', async (t) => {
  const w = await world(); t.after(w.close);
  const landing = await w.req('/');
  assert.match(landing.text, /Sign in with Outpost/);
  assert.match(landing.headers.get('content-security-policy'), /default-src 'none'/);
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
  assert.equal(w.ctx.settings.for('100').channels.modLog, 'mod-log');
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
  const auditPage = await w.req('/g/100/audit');
  assert.match(auditPage.text, /modlog[\s\S]*dashboard/);
  const stores = await w.req('/g/100/freegames/stores', { method: 'POST', form: [['csrf', csrf], ['store', 'steam'], ['store', 'gog'], ['store', 'evil']] });
  assert.equal(stores.status, 303);
  assert.deepEqual(w.ctx.settings.for('100').freeGames.stores, ['steam', 'gog']);
});

test('every tab renders; cases are escaped; logout ends the session', async (t) => {
  const w = await world(); t.after(w.close);
  await w.signIn();
  for (const tab of ['', 'settings', 'freegames', 'rss', 'status', 'ai', 'digest', 'cases', 'logs', 'audit']) {
    const r = await w.req(`/g/100/${tab}`);
    assert.equal(r.status, 200, tab);
  }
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
