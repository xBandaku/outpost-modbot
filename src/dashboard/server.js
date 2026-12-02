// The web dashboard: a small node:http app inside the bot process, so edits apply live.
// Sign-in: Outpost OAuth2 (code + PKCE + client secret, scopes identify+guilds). Access to a server
// needs Manage Server (or Administrator/owner), checked through the bot's own view of the member.
import { readFileSync } from 'node:fs';
import { PermissionFlags } from '@fluxerjs/core';
import { html } from './html.js';
import { layout, landing, settingRow, md, when, initials } from './views.js';
import { Limiter, Sessions, cookie, parseCookies, pkcePair, randomId, readForm, safeEqual, sign, unsign } from './security.js';
import { SETTABLE, parseSetting, getPath } from '../settings.js';
import { STORES } from '../freegames.js';
import { STEAM_PRESETS, steamNewsUrl } from '../features/rss.js';
import { STATUS_TYPES } from '../features/serverstatus.js';
import { showValue } from '../features/settingsaudit.js';
import { CASE_ICONS } from '../cases.js';

const CSS = readFileSync(new URL('./style.css', import.meta.url), 'utf8');
const FAVICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><polygon points="8,2 24,2 31,16 24,30 8,30 1,16" fill="#04060c" stroke="#00f0ff" stroke-width="2"/><text x="16" y="21" font-size="14" text-anchor="middle" fill="#ff2bd6" font-family="monospace">H</text></svg>';
const TEXT_TYPES = new Set([0, 5, 15]);

/** Extra dashboard-only settings (not in !set) for the AI chat and free games tabs. */
export const EXTRA = {
  aichat: { path: 'aiChat.enabled', type: 'bool', about: 'AI replies when someone @mentions the bot (needs an API key; costs money per reply)' },
  aichannels: { path: 'aiChat.channels', type: 'channels', about: 'channels where the AI answers every message' },
  aimentions: { path: 'aiChat.respondToMentions', type: 'bool', about: 'answer @mentions anywhere' },
  aicooldown: { path: 'aiChat.cooldownSeconds', type: 'number', about: 'seconds between replies to the same person' },
  aidaily: { path: 'aiChat.maxRepliesPerDay', type: 'number', about: 'daily reply cap for this server' },
};
const ALL_DEFS = { ...SETTABLE, ...EXTRA };
const SECTIONS = [
  ['Channels', (k, d) => ['channel', 'channels'].includes(d.type) || k === 'prefix' || k === 'welcomemessage'],
  ['Roles', (k, d) => ['role', 'roles'].includes(d.type)],
  ['Switches', (k, d) => d.type === 'bool'],
  ['Limits & actions', (k, d) => ['number', 'choice'].includes(d.type)],
];

export function createDashboard({ ctx, oauth, secret, publicUrl, version = '', secureCookies = true, now = Date.now, limits = {} }) {
  const sessions = new Sessions({ now });
  const pending = new Map(); // state -> { verifier, at }
  const lim = {
    ip: new Limiter({ max: limits.ip ?? 240, windowMs: 60e3, now }),
    login: new Limiter({ max: limits.login ?? 15, windowMs: 10 * 60e3, now }),
    post: new Limiter({ max: limits.post ?? 40, windowMs: 60e3, now }),
    heavy: new Limiter({ max: limits.heavy ?? 3, windowMs: 60e3, now }),
  };
  const origin = new URL(publicUrl).origin;
  const permCache = new Map(); // `${sid}:${guildId}` -> { ok, at }

  const ipOf = (req) => {
    const remote = req.socket?.remoteAddress ?? '';
    const proxied = /^(127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::1|::ffff:(127|10|172|192)\.)/.test(remote);
    return (proxied && (req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim())) || remote;
  };
  const sessionOf = (req) => sessions.get(unsign(parseCookies(req.headers.cookie).hb_sid, secret));

  function send(res, status, body, headers = {}) {
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin',
      'x-frame-options': 'DENY', 'content-security-policy': "default-src 'none'; style-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      ...(secureCookies ? { 'strict-transport-security': 'max-age=31536000' } : {}), ...headers,
    });
    res.end(String(body));
  }
  const redirect = (res, to, headers = {}) => { res.writeHead(303, { location: to, 'cache-control': 'no-store', ...headers }); res.end(); };
  const back = (res, path, text, err = false) => redirect(res, `${path}${path.includes('?') ? '&' : '?'}${err ? 'err' : 'ok'}=${encodeURIComponent(String(text).slice(0, 300))}`);
  const flashOf = (url) => (url.searchParams.get('err') ? { err: true, text: url.searchParams.get('err') } : url.searchParams.get('ok') ? { text: url.searchParams.get('ok') } : null);
  const page = (res, opts) => send(res, 200, layout({ version, ...opts }));
  const errorPage = (res, status, text, session = null) => send(res, status, layout({ version, title: 'Error', session, body: html`<div class="panel"><h2>${status === 403 ? 'Access denied' : status === 404 ? 'Not found' : 'Error'}</h2><p>${text}</p><a class="btn" href="/">Back</a></div>` }));

  const guildById = (id) => ctx.guildList().find((g) => g.id === id) ?? null;

  /** Manage Server / Administrator / owner, from the bot's own member data (fresh every 60s). */
  async function canManage(session, guild) {
    if (!guild || !session.guildIds.has(guild.id)) return false;
    const key = `${session.id}:${guild.id}`;
    const hit = permCache.get(key);
    if (hit && now() - hit.at < 60e3) return hit.ok;
    let ok;
    if (ctx.isBotOwner?.(session.user.id)) ok = true; // bot owners outrank every server permission
    else if (guild.ownerId && guild.ownerId === session.user.id) ok = true;
    else {
      try {
        const member = await guild.members.fetch(session.user.id, { force: true });
        ok = !!member?.permissions?.has?.(PermissionFlags.ManageGuild);
      } catch (err) {
        // Not in the server any more (kicked, banned, left): no access, whatever the sign-in snapshot said.
        // Only a passing API error falls back to the permissions captured at sign-in.
        const gone = err?.code === 'MEMBER_NOT_FOUND' || err?.status === 404 || err?.statusCode === 404;
        const bits = gone ? null : session.oauthPerms.get(guild.id);
        ok = bits != null &&((bits & PermissionFlags.Administrator) !== 0n || (bits & PermissionFlags.ManageGuild) !== 0n);
      }
    }
    permCache.set(key, { ok, at: now() });
    return ok;
  }

  const channelsOf = (guild) => [...(guild.channels?.values?.() ?? [])].filter((c) => TEXT_TYPES.has(c.type)).map((c) => ({ id: c.id, name: c.name, type: c.type })).sort((a, b) => a.name.localeCompare(b.name));
  const rolesOf = (guild) => [...(guild.roles?.values?.() ?? [])].filter((r) => r.id !== guild.id && !r.managed).map((r) => ({ id: r.id, name: r.name, position: r.position ?? 0 })).sort((a, b) => b.position - a.position);
  /** Channel picker: a required "choose a channel" placeholder, preselecting the first channel whose name fits the purpose. */
  const FEED_CHANNELS = [/^announcements?$/, /patch|update|news/, /announce/];
  const channelSelect = (guild, name, prefer = FEED_CHANNELS) => {
    const chans = channelsOf(guild).filter((c) => c.type !== 15);
    const pick = prefer.map((re) => chans.find((c) => re.test(c.name.toLowerCase()))).find(Boolean);
    return html`<select name="${name}" required><option value="" ${pick ? '' : 'selected'} disabled>— choose a channel —</option>${chans.map((c) => html`<option value="${c.id}" ${pick?.id === c.id ? 'selected' : ''}>#${c.name}</option>`)}</select>`;
  };
  const chanName = (guild, id) => guild.channels?.get?.(id)?.name ?? id;
  const namesOf = (guild) => ({ user: (id) => { const m = guild.members?.get?.(id); return m ? (m.displayName ?? m.user?.globalName ?? m.user?.username) : null; }, channel: (id) => guild.channels?.get?.(id)?.name ?? null, role: (id) => guild.roles?.get?.(id)?.name ?? null });
  const userName = (guild, id) => { const m = guild.members?.get?.(id); return m?.displayName ?? m?.user?.globalName ?? m?.user?.username ?? (id ? `…${String(id).slice(-6)}` : '—'); };

  function rowsFor(guild, keys, csrf, action) {
    const cfg = ctx.settings.for(guild.id);
    const over = ctx.settings.overrides(guild.id);
    const options = { channels: channelsOf(guild), roles: rolesOf(guild) };
    return keys.map((key) => settingRow({ key, def: ALL_DEFS[key], value: getPath(cfg, ALL_DEFS[key].path), custom: ALL_DEFS[key].path in over, csrf, action, options }));
  }

  // ---------------- pages ----------------
  const tabs = {
    async '' ({ guild }) {
      const cases = (ctx.cases?.file?.data?.cases ?? []).filter((c) => c.guildId === guild.id);
      const week = now() - 7 * 864e5;
      const feeds = ctx.rss?.feedsOf(guild.id) ?? [];
      const games = ctx.freeGames?.historySince(guild.id, now() - 30 * 864e5) ?? [];
      const servers = ctx.serverStatus?.serversOf(guild.id) ?? [];
      const up = servers.filter((s) => ctx.serverStatus.results[s.id]?.online).length;
      const audit = ctx.settingsAudit?.list(guild.id, 5) ?? [];
      const cfg = ctx.settings.for(guild.id);
      const off = ctx.backupOffsite;
      return html`<h1>${guild.name} <span class="glow">overview</span></h1><p class="sub">${guild.memberCount ?? '?'} members · prefix <code>${cfg.prefix}</code></p>
<div class="grid"><div class="stat"><div class="n">${cases.length}</div><div class="l">cases · ${cases.filter((c) => Date.parse(c.at) > week).length} this week</div></div>
<div class="stat"><div class="n">${games.filter((g) => !g.upcoming).length}</div><div class="l">free games posted · 30d</div></div>
<div class="stat"><div class="n">${feeds.length}</div><div class="l">rss feeds</div></div>
<div class="stat"><div class="n">${servers.length ? `${up}/${servers.length}` : '—'}</div><div class="l">game servers online</div></div></div>
<div class="cols mt20"><div class="panel"><h2>Features</h2><table>${[
  ['Automod', cfg.automod?.enabled], ['Free game alerts', cfg.freeGames?.enabled], ['RSS feeds', cfg.rss?.enabled !== false], ['Weekly digest', cfg.digest?.enabled !== false],
  ['!lfg posts', cfg.lfg?.enabled !== false], ['AI chat', cfg.aiChat?.enabled], ['Verification', cfg.verification?.enabled], ['Leveling', cfg.leveling?.enabled], ['Anti-nuke', cfg.antinuke?.enabled],
].map(([n, on]) => html`<tr><td>${n}</td><td><span class="tag ${on ? 'on' : 'off'}">${on ? 'on' : 'off'}</span></td></tr>`)}</table></div>
<div class="panel"><h2>Recent setting changes</h2>${audit.length ? html`<table>${audit.map((e) => html`<tr><td class="mono">${e.setting}</td><td>${showValue(e.value).length > 60 ? `${showValue(e.value).slice(0, 57)}…` : showValue(e.value)}</td><td class="muted">${e.source}</td></tr>`)}</table>` : html`<p class="muted">None yet.</p>`}
<h2 class="mt18">Backups</h2><p class="muted">Nightly local backup on the VPS${off?.enabled ? html` · off-site copy via <b>${off.type}</b>: ${off.last ? html`last ${when(off.last.at)}` : 'none yet'}${off.lastError ? html` <span class="tag bad">failed ${when(off.lastError.at)}</span>` : ''}` : html` · <span class="tag warn">off-site copies not configured</span>`}</p></div></div>`;
    },

    async settings({ guild, session }) {
      const action = `/g/${guild.id}/settings`;
      return html`<h1>Bot <span class="glow">settings</span></h1><p class="sub">The same settings as <code>!set</code>. Every change is logged in the settings audit and the mod log.</p>
${SECTIONS.map(([title, test]) => html`<div class="panel"><h2>${title}</h2>${rowsFor(guild, Object.keys(SETTABLE).filter((k) => test(k, SETTABLE[k])), session.csrf, action)}</div>`)}`;
    },

    async freegames({ guild, session }) {
      const cfg = ctx.settings.for(guild.id).freeGames ?? {};
      const stores = cfg.stores ?? [];
      const hist = (ctx.freeGames?.store?.data?.history ?? []).filter((h) => h.guildId === guild.id).slice(-25).reverse();
      const upcoming = ctx.freeGames?.latest?.upcoming ?? [];
      const action = `/g/${guild.id}/settings?back=freegames`;
      return html`<h1>Free game <span class="glow">alerts</span></h1><p class="sub">Posts free-to-keep games from Epic, Steam, GOG and more. Checked every ${cfg.pollMinutes ?? 30} minutes.</p>
<div class="panel"><h2>Alert settings</h2>${rowsFor(guild, ['freegameson', 'freegames', 'freegamesping', 'freegamesupcoming'], session.csrf, action)}
<form method="post" action="/g/${guild.id}/freegames/stores" class="row"><input type="hidden" name="csrf" value="${session.csrf}"><div class="k">stores<small>which stores to follow</small></div>
<div class="checks"><label><input type="checkbox" name="store" value="all" ${stores.includes('all') ? 'checked' : ''}> all</label>${Object.entries(STORES).filter(([k]) => k !== 'other').map(([k, n]) => html`<label><input type="checkbox" name="store" value="${k}" ${stores.includes(k) ? 'checked' : ''}> ${n}</label>`)}</div>
<div class="actions"><button class="btn small">Save</button></div></form></div>
<div class="cols"><div class="panel"><h2>Actions</h2><form method="post" action="/g/${guild.id}/freegames/check" class="inline-form"><input type="hidden" name="csrf" value="${session.csrf}"><button class="btn">⟳ Check stores now</button></form>
<form method="post" action="/g/${guild.id}/freegames/rolemenu" class="inline-form mt16"><input type="hidden" name="csrf" value="${session.csrf}"><label>Post the store ping-role menu in<select name="channel">${channelsOf(guild).map((c) => html`<option value="${c.id}" ${c.id === cfg.channel || c.name === cfg.channel ? 'selected' : ''}>#${c.name}</option>`)}</select></label><button class="btn mag">Post menu</button></form></div>
<div class="panel"><h2>Next on Epic</h2>${upcoming.length ? html`<table>${upcoming.map((u) => html`<tr><td><a href="${u.url}" target="_blank" rel="noopener noreferrer">${u.title}</a></td><td class="muted">${when(u.startsAt)}</td></tr>`)}</table>` : html`<p class="muted">Nothing announced yet.</p>`}</div></div>
<div class="panel"><h2>Recently posted</h2>${hist.length ? html`<table><tr><th>Game</th><th>Store</th><th>Posted</th><th></th></tr>${hist.map((h) => html`<tr><td>${h.upcoming ? '🔜 ' : ''}<a href="${h.url}" target="_blank" rel="noopener noreferrer">${h.title}</a></td><td>${h.store}</td><td class="muted">${when(h.at)}</td><td>${h.messageId ? html`<a href="${ctx.messageUrl(guild.id, h.channelId, h.messageId)}" target="_blank" rel="noopener noreferrer">jump ↗</a>` : ''}</td></tr>`)}</table>` : html`<p class="muted">Nothing posted yet.</p>`}</div>`;
    },

    async rss({ guild, session }) {
      const feeds = ctx.rss?.feedsOf(guild.id) ?? [];
      return html`<h1>RSS <span class="glow">feeds</span></h1><p class="sub">New posts from any RSS/Atom feed, including Steam patch notes.</p>
<div class="panel"><h2>Feeds (${feeds.length})</h2>${feeds.length ? html`<table><tr><th>Name</th><th>Channel</th><th>Last post</th><th>Health</th><th></th></tr>${feeds.map((f) => html`<tr><td><b>${f.name ?? f.title ?? 'Feed'}</b><br><span class="mono muted">${f.url}</span></td><td>#${chanName(guild, f.channelId)}</td>
<td>${f.lastPost ? html`${f.lastPost.messageId ? html`<a href="${ctx.messageUrl(guild.id, f.lastPost.channelId, f.lastPost.messageId)}" target="_blank" rel="noopener noreferrer">${f.lastPost.title}</a>` : f.lastPost.title}<br><span class="muted">${when(f.lastPost.at)}</span>` : html`<span class="muted">—</span>`}</td>
<td>${f.failures ? html`<span class="tag bad">${f.failures} errors</span>` : html`<span class="tag on">ok</span>`}</td>
<td><form method="post" action="/g/${guild.id}/rss/remove"><input type="hidden" name="csrf" value="${session.csrf}"><input type="hidden" name="id" value="${f.id}"><button class="btn small danger">Remove</button></form></td></tr>`)}</table>` : html`<p class="muted">No feeds yet.</p>`}</div>
<div class="cols"><div class="panel"><h2>Add a feed</h2><form method="post" action="/g/${guild.id}/rss/add" class="inline-form"><input type="hidden" name="csrf" value="${session.csrf}">
<label>Feed URL<input type="url" name="url" required placeholder="https://…/feed.xml"></label><label>Channel${channelSelect(guild, 'channel')}</label><label>Name (optional)<input type="text" name="name" maxlength="80"></label><button class="btn">Add</button></form></div>
<div class="panel"><h2>Steam patch notes</h2><form method="post" action="/g/${guild.id}/rss/preset" class="inline-form"><input type="hidden" name="csrf" value="${session.csrf}">
<label>Game<select name="preset">${Object.entries(STEAM_PRESETS).map(([k, p]) => html`<option value="${k}">${p.name}</option>`)}</select></label><label>Channel${channelSelect(guild, 'channel', [/patch|update/, /news/, /^announcements?$/, /announce/])}</label><button class="btn mag">Add preset</button></form></div></div>`;
    },

    async status({ guild, session }) {
      const ss = ctx.serverStatus;
      const servers = ss?.serversOf(guild.id) ?? [];
      const panel = ss?.panelOf(guild.id);
      const o = ss?.options() ?? {};
      return html`<h1>Game server <span class="glow">status</span></h1><p class="sub">A self-updating panel in #${o.channel ?? 'server-status'}, refreshed every ${o.intervalMinutes ?? 2} minutes. ${panel ? html`<a href="${ctx.messageUrl(guild.id, panel.channelId, panel.messageId)}" target="_blank" rel="noopener noreferrer">Open the panel ↗</a>` : html`<span class="tag warn">no panel posted yet</span>`}</p>
<div class="panel"><h2>Servers</h2>${servers.length ? html`<table><tr><th>Server</th><th>Address</th><th>State</th><th>Players</th><th></th></tr>${servers.map((s) => { const r = ss.results[s.id]; return html`<tr><td><b>${s.name}</b> <span class="mono muted">#${s.id}</span></td><td class="mono">${s.type} ${s.url ?? `${s.host}:${s.port}`}</td>
<td><span class="dot ${!r ? 'idle' : r.online ? 'up' : 'down'}"></span>${!r ? 'checking' : r.online ? `online${r.ping != null ? ` · ${r.ping} ms` : ''}` : `offline${r.error ? ` · ${r.error}` : ''}`}</td><td>${r?.players != null ? `${r.players}${r.maxPlayers ? `/${r.maxPlayers}` : ''}` : '—'}</td>
<td><form method="post" action="/g/${guild.id}/status/remove"><input type="hidden" name="csrf" value="${session.csrf}"><input type="hidden" name="id" value="${s.id}"><button class="btn small danger">Remove</button></form></td></tr>`; })}</table>` : html`<p class="muted">No game servers yet.</p>`}</div>
<div class="cols"><div class="panel"><h2>Add a server</h2><form method="post" action="/g/${guild.id}/status/add" class="inline-form"><input type="hidden" name="csrf" value="${session.csrf}">
<label>Name<input type="text" name="name" maxlength="60" required placeholder="ARK PvE"></label><label>Type<select name="type">${Object.keys(STATUS_TYPES).map((t) => html`<option value="${t}">${t}</option>`)}</select></label><label>Address<input type="text" name="address" required placeholder="host:port or URL"></label><button class="btn">Add</button></form>
<p class="muted mt12">a2s = Steam query port (ARK, most Steam servers) · palworld = REST API port 8212, password in the bot's .env as PALWORLD_ADMIN_PASSWORD · tcp = port check · http = URL check (Dune: Awakening is hosted by Funcom, so only http/tcp checks work).</p></div>
<div class="panel"><h2>Panel</h2><form method="post" action="/g/${guild.id}/status/panel" class="inline-form"><input type="hidden" name="csrf" value="${session.csrf}"><label>Post (or re-post) the panel in<select name="channel">${channelsOf(guild).map((c) => html`<option value="${c.id}" ${c.id === o.channel || c.name === (o.channel ?? 'server-status') ? 'selected' : ''}>#${c.name}</option>`)}</select></label><button class="btn mag">Post panel</button></form></div></div>`;
    },

    async ai({ guild, session }) {
      const cfg = ctx.settings.for(guild.id).aiChat ?? {};
      const ready = ctx.aiChat?.ready?.();
      return html`<h1>AI <span class="glow">chat</span></h1><p class="sub">Provider <code>${cfg.provider ?? 'anthropic'}</code> · model <code>${cfg.model ?? '—'}</code> · ${ready ? html`<span class="tag on">API key present</span>` : html`<span class="tag warn">no API key (AI_CHAT_API_KEY) — can't be turned on</span>`}</p>
<div class="panel"><h2>AI chat</h2>${rowsFor(guild, Object.keys(EXTRA), session.csrf, `/g/${guild.id}/settings?back=ai`)}</div>`;
    },

    async digest({ guild, session }) {
      const card = ctx.digest?.build(guild)?.toJSON?.();
      const last = ctx.digest?.store?.data?.lastSent?.[guild.id];
      return html`<h1>Weekly <span class="glow">digest</span></h1><p class="sub">Every Sunday after 18:00 (America/New_York): the week's free games, Epic previews and feed posts with jump links. Last sent: ${when(last)}.</p>
<div class="panel"><h2>Settings</h2>${rowsFor(guild, ['digest', 'digestchannel'], session.csrf, `/g/${guild.id}/settings?back=digest`)}
<form method="post" action="/g/${guild.id}/digest/post" class="mt14"><input type="hidden" name="csrf" value="${session.csrf}"><button class="btn mag">Post it now</button></form></div>
<div class="panel"><h2>Preview</h2>${card ? html`<h3>${card.title}</h3><div>${md(card.description, namesOf(guild))}</div>` : html`<p class="muted">Nothing to report this week yet.</p>`}</div>`;
    },

    async cases({ guild, url }) {
      const type = url.searchParams.get('type') ?? '';
      const user = (url.searchParams.get('user') ?? '').trim();
      const pageNo = Math.max(1, Number(url.searchParams.get('page')) || 1);
      let list = (ctx.cases?.file?.data?.cases ?? []).filter((c) => c.guildId === guild.id && (!type || c.type === type) && (!user || c.userId === user || c.moderatorId === user)).reverse();
      const total = list.length;
      list = list.slice((pageNo - 1) * 50, pageNo * 50);
      const q = (p) => `?${new URLSearchParams({ type, user, page: String(p) })}`;
      return html`<h1>Moderation <span class="glow">cases</span></h1><p class="sub">${total} case${total === 1 ? '' : 's'}${type ? ` of type ${type}` : ''}.</p>
<div class="panel"><form method="get" class="inline-form"><label>Type<select name="type"><option value="">all</option>${Object.keys(CASE_ICONS).map((t) => html`<option ${t === type ? 'selected' : ''}>${t}</option>`)}</select></label><label>User or moderator ID<input type="text" name="user" value="${user}"></label><button class="btn">Filter</button></form></div>
<div class="panel">${list.length ? html`<table><tr><th>#</th><th>Type</th><th>User</th><th>Moderator</th><th>Reason</th><th>When</th></tr>${list.map((c) => html`<tr><td class="mono">${c.id}</td><td>${CASE_ICONS[c.type] ?? '•'} ${c.type}${c.duration ? html` <span class="muted">${c.duration}</span>` : ''}</td><td>${userName(guild, c.userId)}<br><span class="mono muted">${c.userId}</span></td><td>${userName(guild, c.moderatorId)}</td><td>${c.reason}</td><td class="muted">${when(c.at)}</td></tr>`)}</table>
<div class="pager">${pageNo > 1 ? html`<a class="btn small" href="${q(pageNo - 1)}">← Newer</a>` : ''}${pageNo * 50 < total ? html`<a class="btn small" href="${q(pageNo + 1)}">Older →</a>` : ''}</div>` : html`<p class="muted">No cases.</p>`}</div>`;
    },

    async logs({ guild }) {
      const list = ctx.logbook?.list(guild.id, 100) ?? [];
      return html`<h1>Bot <span class="glow">logs</span></h1><p class="sub">The latest ${list.length} cards the bot sent to its log channels.${list.some((e) => e.posted === false) ? html` <span class="tag warn">some weren't delivered: check the log channel settings</span>` : ''}</p>
<div class="panel">${list.length ? html`<table><tr><th>When</th><th>Channel</th><th>Entry</th></tr>${list.map((e) => html`<tr><td class="muted nowrap">${when(e.at)}</td><td class="mono">#${ctx.findChannel(guild, e.channel)?.name ?? e.channel}${e.posted === false ? html`<br><span class="tag warn" title="the channel is missing or the bot can't post there">not delivered</span>` : ''}</td><td><b>${e.title}</b><div>${md(e.description, namesOf(guild))}</div>${e.fields?.length ? html`<div class="muted">${e.fields.map((f, i) => html`${i ? ' · ' : ''}${f.name}: ${md(f.value, namesOf(guild))}`)}</div>` : ''}</td></tr>`)}</table>` : html`<p class="muted">Nothing logged yet.</p>`}</div>`;
    },

    async audit({ guild }) {
      const list = ctx.settingsAudit?.list(guild.id, 200) ?? [];
      return html`<h1>Settings <span class="glow">audit</span></h1><p class="sub">Every change from <code>!set</code>, <code>!autosetup</code>, other commands and this dashboard.</p>
<div class="panel">${list.length ? html`<table><tr><th>When</th><th>Setting</th><th>Change</th><th>By</th><th>Via</th></tr>${list.map((e) => html`<tr><td class="muted">${when(e.at)}</td><td class="mono">${e.setting}</td><td>${showValue(e.old)} → <b>${showValue(e.value)}</b>${e.reset ? html` <span class="tag off">reset</span>` : ''}</td><td>${userName(guild, e.by)}</td><td><span class="tag ${e.source === 'dashboard' ? 'mag' : 'on'}">${e.source}</span></td></tr>`)}</table>` : html`<p class="muted">No changes recorded yet.</p>`}</div>`;
    },
  };

  // ---------------- actions (POST) ----------------
  function applySetting(guild, session, form) {
    const key = form.get('key');
    const def = ALL_DEFS[key];
    if (!def) throw new Error('unknown setting');
    const meta = { by: session.user.id, source: 'dashboard' };
    if (form.get('op') === 'reset') { ctx.settings.reset(guild.id, def.path, meta); return `${key} reset to the default`; }
    let raw;
    if (def.type === 'bool') raw = form.getAll('value').at(-1) ?? 'off';
    else if (def.type === 'channels' || def.type === 'roles') {
      const ids = form.getAll('value').filter(Boolean);
      if (!ids.length) { ctx.settings.set(guild.id, def.path, [], meta); return `${key} cleared`; }
      raw = ids.map((id) => (def.type === 'channels' ? `<#${id}>` : `<@&${id}>`)).join(' ');
    } else raw = form.get('value') ?? '';
    if (def.type === 'channel' && /^\d+$/.test(raw)) raw = `<#${raw}>`;
    if (def.type === 'role' && /^\d+$/.test(raw)) raw = `<@&${raw}>`;
    if (key === 'aichat' && /^on$/i.test(raw) && !ctx.aiChat?.ready?.()) throw new Error('AI chat needs AI_CHAT_API_KEY in the bot\'s .env first');
    if (!String(raw).trim()) { ctx.settings.reset(guild.id, def.path, meta); return `${key} reset to the default`; }
    const r = parseSetting(def, raw, guild);
    if (r.error) throw new Error(r.error.replace(/`/g, ''));
    if (key === 'prefix' && (r.value.length > 3 || /\s/.test(r.value))) throw new Error('the prefix must be 1-3 characters with no spaces');
    if (def.type === 'number' && (key === 'aicooldown' ? r.value < 5 : false)) throw new Error('cooldown must be at least 5 seconds');
    ctx.settings.set(guild.id, def.path, r.value, meta);
    const shown = def.type === 'channel' ? ctx.findChannel(guild, r.value)?.name ?? r.value
      : def.type === 'channels' ? r.value.map((v) => ctx.findChannel(guild, v)?.name ?? v).join(', ') : showValue(r.value);
    return `${key} → ${def.type === 'channels' && !shown ? '(none)' : shown}`;
  }

  const actions = {
    async settings({ guild, session, form, url }) {
      const msg = applySetting(guild, session, form);
      const backTab = ['freegames', 'ai', 'digest'].includes(url.searchParams.get('back')) ? url.searchParams.get('back') : 'settings';
      return [backTab, `Saved: ${msg}`];
    },
    async 'freegames/stores' ({ guild, session, form }) {
      const picked = form.getAll('store').filter((s) => s === 'all' || s in STORES);
      if (!picked.length) throw new Error('pick at least one store');
      ctx.settings.set(guild.id, 'freeGames.stores', picked.includes('all') ? ['all'] : picked, { by: session.user.id, source: 'dashboard' });
      return ['freegames', `Following: ${picked.join(', ')}`];
    },
    async 'freegames/check' ({ guild }) {
      if (!lim.heavy.allow(`check:${guild.id}`)) throw new Error('slow down: try again in a minute');
      const posted = await ctx.freeGames.check();
      return ['freegames', `Checked the stores${typeof posted === 'number' ? `: ${posted} new` : ''}`];
    },
    async 'freegames/rolemenu' ({ guild, session, form }) {
      if (!lim.heavy.allow(`menu:${guild.id}`)) throw new Error('slow down: try again in a minute');
      const channel = guild.channels.get?.(form.get('channel'));
      if (!channel) throw new Error('pick a channel');
      const r = await ctx.freeGames.postRoleMenu(guild, channel.id, session.user.id, 'dashboard');
      return ['freegames', `Role menu posted in #${channel.name}${r?.created?.length ? ` (${r.created.length} roles created)` : ''}`];
    },
    async 'rss/add' ({ guild, session, form }) {
      if (!lim.heavy.allow(`rss:${guild.id}`)) throw new Error('slow down: try again in a minute');
      if (!form.get('channel')) throw new Error('choose a channel for the feed');
      const { feed } = await ctx.rss.addFeed(guild, { url: String(form.get('url') ?? '').trim(), channelId: form.get('channel'), name: String(form.get('name') ?? '').trim().slice(0, 80) || null, by: session.user.id });
      return ['rss', `Added ${feed.name ?? feed.title ?? 'feed'}`];
    },
    async 'rss/preset' ({ guild, session, form }) {
      if (!lim.heavy.allow(`rss:${guild.id}`)) throw new Error('slow down: try again in a minute');
      const p = STEAM_PRESETS[form.get('preset')];
      if (!p) throw new Error('unknown preset');
      if (!form.get('channel')) throw new Error('choose a channel for the feed');
      const { feed } = await ctx.rss.addFeed(guild, { url: steamNewsUrl(p.app), channelId: form.get('channel'), name: `${p.name} (Steam news)`, by: session.user.id });
      return ['rss', `Added ${feed.name}`];
    },
    async 'rss/remove' ({ guild, form }) {
      const f = ctx.rss.removeFeed(guild.id, String(form.get('id')));
      if (!f) throw new Error('no such feed');
      return ['rss', `Removed ${f.name ?? f.title ?? 'feed'}`];
    },
    async 'status/add' ({ guild, session, form }) {
      if (!lim.heavy.allow(`status:${guild.id}`)) throw new Error('slow down: try again in a minute');
      const { server, result } = await ctx.serverStatus.addServer(guild, { name: form.get('name'), type: form.get('type'), address: form.get('address'), by: session.user.id });
      return ['status', `Added ${server.name}: ${result.online ? 'online' : `not answering (${result.error ?? 'offline'})`}`];
    },
    async 'status/remove' ({ guild, form }) {
      const s = await ctx.serverStatus.removeServer(guild, form.get('id'));
      if (!s) throw new Error('no such server');
      return ['status', `Removed ${s.name}`];
    },
    async 'status/panel' ({ guild, form }) {
      if (!lim.heavy.allow(`panel:${guild.id}`)) throw new Error('slow down: try again in a minute');
      const channel = guild.channels.get?.(form.get('channel'));
      if (!channel) throw new Error('pick a channel');
      await ctx.serverStatus.postPanel(guild, channel);
      return ['status', `Panel posted in #${channel.name}`];
    },
    async 'digest/post' ({ guild }) {
      if (!lim.heavy.allow(`digest:${guild.id}`)) throw new Error('slow down: try again in a minute');
      const ok = await ctx.digest.sendFor(guild);
      if (!ok) throw new Error('nothing to post this week, or the digest channel is missing');
      return ['digest', 'Digest posted'];
    },
  };

  // ---------------- auth ----------------
  async function login(req, res) {
    if (!oauth.configured) return send(res, 503, layout({ version, title: 'Sign in', body: landing({ configured: false }) }));
    if (!lim.login.allow(ipOf(req))) return errorPage(res, 429, 'Too many sign-in attempts. Wait a few minutes.');
    const state = randomId(24);
    const { verifier, challenge } = pkcePair();
    pending.set(state, { verifier, at: now() });
    for (const [k, v] of pending) if (now() - v.at > 10 * 60e3) pending.delete(k);
    redirect(res, oauth.authorizeUrl(state, challenge), { 'set-cookie': cookie('hb_state', sign(state, secret), { maxAge: 600, secure: secureCookies }) });
  }

  async function callback(req, res, url) {
    if (!lim.login.allow(ipOf(req))) return errorPage(res, 429, 'Too many sign-in attempts. Wait a few minutes.');
    const state = url.searchParams.get('state');
    const cookieState = unsign(parseCookies(req.headers.cookie).hb_state, secret);
    const p = state && pending.get(state);
    if (url.searchParams.get('error')) return send(res, 400, layout({ version, title: 'Sign in', body: landing({ configured: true, error: `Sign-in was cancelled (${url.searchParams.get('error')}).` }) }));
    if (!p || !safeEqual(state, cookieState) || now() - p.at > 10 * 60e3) return send(res, 400, layout({ version, title: 'Sign in', body: landing({ configured: true, error: 'That sign-in link expired. Try again.' }) }));
    pending.delete(state);
    try {
      const tok = await oauth.exchange(url.searchParams.get('code') ?? '', p.verifier);
      const [user, guilds] = await Promise.all([oauth.me(tok.access_token), oauth.guilds(tok.access_token)]);
      const oauthPerms = new Map();
      for (const g of guilds ?? []) { try { oauthPerms.set(g.id, g.permissions != null ? BigInt(g.permissions) : null); } catch { oauthPerms.set(g.id, null); } }
      const s = sessions.create({ user: { id: user.id, username: user.username, global_name: user.global_name ?? null }, token: tok.access_token, guildIds: new Set((guilds ?? []).map((g) => g.id)), oauthPerms });
      console.log(`[dashboard] ${user.username} (${user.id}) signed in`);
      redirect(res, '/', { 'set-cookie': [cookie('hb_sid', sign(s.id, secret), { secure: secureCookies, maxAge: 12 * 3600 }), cookie('hb_state', '', { maxAge: 0, secure: secureCookies })] });
    } catch (err) {
      console.warn(`[dashboard] sign-in failed: ${err.message}`);
      send(res, 502, layout({ version, title: 'Sign in', body: landing({ configured: true, error: 'Outpost refused the sign-in. Try again; if it keeps failing, the bot owner should check the client secret and redirect URI.' }) }));
    }
  }

  async function home(req, res, session, url) {
    const mine = [];
    for (const g of ctx.guildList()) if (await canManage(session, g)) mine.push(g);
    page(res, { title: 'Servers', session, flash: flashOf(url), body: html`<h1>Your <span class="glow">servers</span></h1><p class="sub">Servers where you have Manage Server and the bot is present.</p>
${mine.length ? html`<div class="grid">${mine.map((g) => html`<a class="guild" href="/g/${g.id}/"><span class="gicon">${initials(g.name)}</span><span><b>${g.name}</b><span>${g.memberCount ?? '?'} members · ${(ctx.cases?.file?.data?.cases ?? []).filter((c) => c.guildId === g.id).length} cases</span></span></a>`)}</div>`
  : html`<div class="panel"><p>No servers to manage. You need <b>Manage Server</b> (or Administrator) in a server where Outpost Head Bot is a member.</p></div>`}` });
  }

  /**
   * Is this POST from our own pages? The Origin header must be ours. Browsers send "Origin: null" for
   * form posts from pages with a strict referrer policy, so then the browser's own Sec-Fetch-Site
   * (same-origin) decides. Every form also carries a CSRF token, checked separately.
   */
  function sameSite(req) {
    const o = req.headers.origin;
    if (o && o !== 'null') return o === origin;
    const site = req.headers['sec-fetch-site'];
    return !site || site === 'same-origin' || site === 'none';
  }

  // ---------------- router ----------------
  async function handle(req, res) {
    const url = new URL(req.url, origin);
    const path = url.pathname;
    if (path === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
    if (!lim.ip.allow(ipOf(req))) return errorPage(res, 429, 'Too many requests. Slow down a little.');
    if (path === '/static/app.css') { res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' }); return res.end(CSS); }
    if (path === '/static/favicon.svg') { res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' }); return res.end(FAVICON); }
    if (path === '/login' && req.method === 'GET') return login(req, res);
    if (path === '/auth/callback' && req.method === 'GET') return callback(req, res, url);

    const session = sessionOf(req);
    if (req.method === 'POST') {
      if (!sameSite(req)) return errorPage(res, 403, 'Cross-site request blocked.');
      if (!session) return redirect(res, '/');
      if (!lim.post.allow(session.user.id)) return errorPage(res, 429, 'Too many changes in a minute. Wait a moment.', session);
      const form = await readForm(req);
      if (!safeEqual(form.get('csrf'), session.csrf)) return errorPage(res, 403, 'Your form expired. Reload the page and try again.', session);
      if (path === '/logout') {
        sessions.destroy(session.id);
        oauth.revoke?.(session.token);
        return redirect(res, '/', { 'set-cookie': cookie('hb_sid', '', { maxAge: 0, secure: secureCookies }) });
      }
      const m = /^\/g\/(\d+)\/([a-z/]+)$/.exec(path);
      const guild = m && guildById(m[1]);
      if (!m || !actions[m[2]]) return errorPage(res, 404, 'No such action.', session);
      if (!guild || !(await canManage(session, guild))) return errorPage(res, 403, 'You need Manage Server in that server.', session);
      try {
        const [tab, msg] = await ctx.withGuild(guild, () => actions[m[2]]({ guild, session, form, url }));
        return back(res, `/g/${guild.id}/${tab === '' ? '' : tab}`, msg);
      } catch (err) {
        const tab = m[2] === 'settings' ? (['freegames', 'ai', 'digest'].includes(url.searchParams.get('back')) ? url.searchParams.get('back') : 'settings') : m[2].split('/')[0];
        return back(res, `/g/${guild.id}/${tab}`, err.message, true);
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return errorPage(res, 405, 'Method not allowed.');
    if (!session) return path === '/' ? page(res, { title: 'Sign in', body: landing({ configured: oauth.configured }) }) : redirect(res, '/');
    if (path === '/') return home(req, res, session, url);
    const m = /^\/g\/(\d+)\/([a-z]*)$/.exec(path);
    if (!m || !(m[2] in tabs)) return errorPage(res, 404, 'That page does not exist.', session);
    const guild = guildById(m[1]);
    if (!guild || !(await canManage(session, guild))) return errorPage(res, 403, 'You need Manage Server (or Administrator) in that server, and the bot has to be in it.', session);
    const body = await ctx.withGuild(guild, () => tabs[m[2]]({ guild, session, url }));
    return page(res, { title: `${guild.name} · ${m[2] || 'overview'}`, session, guild, tab: m[2], flash: flashOf(url), body });
  }

  return {
    sessions, pending,
    async handle(req, res) {
      try { await handle(req, res); } catch (err) {
        console.warn(`[dashboard] ${req.method} ${req.url}: ${err.stack ?? err.message}`);
        if (!res.headersSent) errorPage(res, err.status ?? 500, err.status === 413 ? 'That form was too large.' : 'Something went wrong. Try again.');
        else res.end();
      }
    },
  };
}
