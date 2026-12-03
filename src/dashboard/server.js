// The web dashboard: a small node:http app inside the bot process, so edits apply live.
// Sign-in: Outpost OAuth2 (code + PKCE + client secret, scopes identify+guilds). Access to a server
// needs Manage Server (or Administrator/owner), checked through the bot's own view of the member.
import { readFileSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';
import { ChannelType, PermissionFlags } from '@fluxerjs/core';
import { html } from './html.js';
import { layout as renderLayout, landing, settingRow, settingLabel, md, when, initials, moduleTabs } from './views.js';
import { Limiter, Sessions, cookie, parseCookies, pkcePair, randomId, readForm, safeEqual, sign, unsign } from './security.js';
import { SETTABLE, parseSetting, getPath } from '../settings.js';
import { STORES } from '../freegames.js';
import { STEAM_PRESETS, steamNewsUrl } from '../features/rss.js';
import { STATUS_TYPES } from '../features/serverstatus.js';
import { showValue } from '../features/settingsaudit.js';
import { CASE_ICONS } from '../cases.js';
import { setupChannelPermissions } from '../features/setup.js';
import { channelPermissions } from '../perms.js';
import { formatWelcome } from '../welcome.js';
import { pollFromFields, MAX_POLL_MS } from '../poll.js';
import { LOG_FALLBACK } from '../auditlog.js';
import { verificationRoleIsSafe } from '../features/verification.js';

const CHANNEL_TEMPLATES = new Map([
  ['modlog', ['mod-log', 'staff']], ['automodlog', ['automod-log', 'staff']], ['messagelog', ['message-log', 'staff']],
  ['modmail', ['modmail', 'staff']], ['staffreportchannel', ['staff-reports', 'staff']],
  ['welcome', ['welcome', 'readOnly']], ['goodbye', ['goodbye', 'readOnly']], ['rules', ['rules', 'readOnly']],
  ['starboard', ['starboard', 'readOnly']], ['polls', ['polls', 'readOnly']], ['verifychannel', ['verify', 'verification']],
  ['raidchannels', ['general-chat', 'inherit']], ['honeypotchannel', ['do-not-post', 'inherit']],
  ['freegames', ['free-games', 'readOnly']], ['digestchannel', ['weekly-digest', 'readOnly']],
  ['lfgchannel', ['looking-for-group', 'inherit']], ['statuschannel', ['server-status', 'readOnly']],
  ['suggestionschannel', ['suggestions', 'inherit']], ['birthdaychannel', ['birthdays', 'readOnly']],
  ['countingchannel', ['counting', 'inherit']],
  ['levelannounce', ['level-ups', 'readOnly']], ['levelignore', ['off-topic', 'inherit']],
  ...Object.entries(SETTABLE).filter(([, def]) => def.path.startsWith('logging.routes.'))
    .map(([key, def]) => [key, [`log-${def.path.split('.').at(-1)}`, 'staff']]),
]);

const CSS = readFileSync(new URL('./style.css', import.meta.url), 'utf8');
const FONTS = new Map(['/static/jetbrains-mono.ttf', '/static/jetbrains-mono-italic.ttf']
  .map((path) => [path, readFileSync(new URL(path.replace('/static/', './'), import.meta.url))]));
const CSS_VERSION = createHash('sha256').update(CSS).digest('hex').slice(0, 12);
const layout = (options) => renderLayout({ ...options, cssVersion: CSS_VERSION });
const SETTINGS_JS = readFileSync(new URL('./settings-client.js', import.meta.url), 'utf8');
const OVERVIEW_JS = readFileSync(new URL('./overview-client.js', import.meta.url), 'utf8');
const ENTITY_PICKER_JS = readFileSync(new URL('./entity-picker.js', import.meta.url), 'utf8');
const TICKET_WIZARD_JS = readFileSync(new URL('./ticket-wizard.js', import.meta.url), 'utf8');
const COMMANDS_JS = readFileSync(new URL('./commands-client.js', import.meta.url), 'utf8');
const RSS_JS = readFileSync(new URL('./rss-client.js', import.meta.url), 'utf8');
const ROLE_MENU_JS = readFileSync(new URL('./role-menu-client.js', import.meta.url), 'utf8');
const MEMBER_SETTINGS = new Map([
  ['welcomeon', 'Send welcome messages'], ['welcome', 'Welcome channel'], ['rules', 'Rules channel'],
  ['welcomemessage', 'Welcome message'], ['goodbyeon', 'Send goodbye messages'],
  ['goodbye', 'Goodbye channel'], ['goodbyemessage', 'Goodbye message'],
]);
const FAVICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><polygon points="8,2 24,2 31,16 24,30 8,30 1,16" fill="#04060c" stroke="#00f0ff" stroke-width="2"/><text x="16" y="21" font-size="14" text-anchor="middle" fill="#ff2bd6" font-family="monospace">H</text></svg>';
const TEXT_TYPES = new Set([0, 5, 15]);
const isPostableChannel = (channel) => TEXT_TYPES.has(channel?.type) && channel.type !== ChannelType.GuildForum;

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
  ['Channels', (k, d) => ['channel', 'channels', 'text'].includes(d.type)],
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
      'x-frame-options': 'DENY', 'content-security-policy': "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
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
  async function canManage(session, guild, { fresh = false } = {}) {
    if (!guild || !session.guildIds.has(guild.id)) return false;
    const key = `${session.id}:${guild.id}`;
    const hit = permCache.get(key);
    if (!fresh && hit && now() - hit.at < 60e3) return hit.ok;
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
        const bits = gone || fresh ? null : session.oauthPerms.get(guild.id);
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
    const chans = channelsOf(guild).filter((c) => c.type !== ChannelType.GuildForum);
    const pick = prefer.map((re) => chans.find((c) => re.test(c.name.toLowerCase()))).find(Boolean);
    return html`<select name="${name}" required><option value="" ${pick ? '' : 'selected'} disabled>— choose a channel —</option>${chans.map((c) => html`<option value="${c.id}" ${pick?.id === c.id ? 'selected' : ''}>#${c.name}</option>`)}</select>`;
  };
  const chanName = (guild, id) => guild.channels?.get?.(id)?.name ?? id;
  const namesOf = (guild) => ({ user: (id) => { const m = guild.members?.get?.(id); return m ? (m.displayName ?? m.user?.globalName ?? m.user?.username) : null; }, channel: (id) => guild.channels?.get?.(id)?.name ?? null, role: (id) => guild.roles?.get?.(id)?.name ?? null });
  const userName = (guild, id) => { const m = guild.members?.get?.(id); return m?.displayName ?? m?.user?.globalName ?? m?.user?.username ?? (id ? `…${String(id).slice(-6)}` : '—'); };

  function auditValue(guild, key, value) {
    const type = ALL_DEFS[key]?.type;
    if (!value || !['channel', 'channels', 'role', 'roles'].includes(type)) return showValue(value);
    const resolve = type.startsWith('channel') ? ctx.findChannel : (server, ref) => server.roles?.get?.(ref) ?? ctx.findRole(server, ref);
    const prefix = type.startsWith('channel') ? '#' : '@';
    const format = (ref) => {
      if (typeof ref !== 'string') return showValue(ref);
      const target = resolve(guild, ref);
      return target ? prefix + target.name : showValue(ref);
    };
    return Array.isArray(value) ? showValue(value.map(format)) : format(value);
  }

  function rowsFor(guild, keys, csrf, action) {
    const cfg = ctx.settings.for(guild.id);
    const over = ctx.settings.overrides(guild.id);
    const options = { channels: channelsOf(guild), roles: rolesOf(guild) };
    return keys.map((key) => {
      const value = getPath(cfg, ALL_DEFS[key].path);
      const type = ALL_DEFS[key].type;
      const resolveChannel = (ref) => ctx.findChannel(guild, ref)?.id ?? ref;
      const displayValue = type === 'channel' ? resolveChannel(value)
        : type === 'channels' && Array.isArray(value) ? value.map(resolveChannel) : value;
      const channelSetup = planChannel(guild, key, displayValue, options.channels, cfg);
      const custom = ALL_DEFS[key].path in over;
      const welcomePage = action.endsWith('?back=welcome');
      const revision = action.endsWith('/settings') || welcomePage ? settingRevision(guild.id, key, value, custom) : null;
      const label = welcomePage ? MEMBER_SETTINGS.get(key) : undefined;
      return settingRow({ key, def: ALL_DEFS[key], value: displayValue, custom, csrf, action, options, channelSetup, revision, label, multiline: welcomePage && key.endsWith('message') });
    });
  }

  function settingRevision(guildId, key, value, custom) {
    return createHmac('sha256', secret).update(JSON.stringify([guildId, key, value, custom])).digest('base64url');
  }

  function planChannel(guild, key, value, channels, cfg) {
    const template = CHANNEL_TEMPLATES.get(key);
    if (!template) return null;
    const [defaultName, profile] = template;
    const isList = ALL_DEFS[key].type === 'channels';
    const selected = (isList ? (Array.isArray(value) ? value : []) : [value]).map((item) => String(item ?? '').toLowerCase());
    if (!isList && channels.some((channel) => selected.includes(channel.id) || selected.includes(channel.name.toLowerCase()))) return null;
    const name = isList ? '' : selected[0];
    const target = /^[a-z0-9_-]{1,100}$/.test(name) && !/^\d+$/.test(name) ? name : defaultName;
    const match = channels.find((channel) => channel.name.toLowerCase() === target);
    if (match) {
      if (selected.includes(match.id) || selected.includes(match.name.toLowerCase())) return null;
      const existing = guild.channels.get(match.id);
      const everyone = guild.roles?.get?.(guild.id);
      const overwrites = existing?.permissionOverwrites?.cache;
      const bits = everyone && overwrites ? channelPermissions({
        guildId: guild.id, everyonePerms: everyone.permissions ?? everyone._permissions,
        memberRoles: [], memberId: null, overwrites, adminBit: PermissionFlags.Administrator,
      }) : null;
      const access = bits === null ? 'Could not verify @everyone access. Check channel permissions before linking.'
        : (bits & PermissionFlags.ViewChannel) === 0n ? '@everyone cannot view. Role and member overrides may grant access.'
          : (bits & PermissionFlags.SendMessages) === 0n ? '@everyone can view. Role and member overrides may allow posting.'
            : '@everyone can view and post. Individual role and member overrides may differ.';
      return { name: target, existing: true, access, id: match.id, profile };
    }
    const roleNames = staffChannelRoles(guild, cfg).map((role) => '@' + role.name);
    const access = {
      staff: '@everyone cannot view. The bot and administrators have access. '
        + (roleNames.length ? `${roleNames.join(', ')} can view and post.` : 'No configured staff roles were found.'),
      verification: '@everyone can view, read history, and react. The bot and administrators can post.',
      readOnly: 'Visibility follows the server’s role permissions. The channel denies posting for @everyone and allows the bot to post.',
      inherit: 'Members use the server’s normal role permissions. The channel grants the bot access to post.',
    };
    return { name: target, existing: false, access: access[profile], profile };
  }

  const staffChannelRoles = (guild, cfg) => (cfg.roles?.staff ?? []).map((role) => ctx.findRole(guild, role)).filter((role) => role && role.id !== guild.id);
  const channelCreations = new Set();
  async function createSettingsChannel(guild, session, key, link) {
    if (!CHANNEL_TEMPLATES.has(key)) throw new Error('This setting does not have a channel template.');
    const isOwner = session.user.id === guild.ownerId;
    const member = isOwner ? null : await guild.members.fetch(session.user.id, { force: true });
    if (!isOwner && !member?.permissions?.has?.(PermissionFlags.ManageChannels)) throw new Error('You need Manage Channels to create a channel.');
    const cfg = ctx.settings.for(guild.id);
    const def = ALL_DEFS[key];
    const value = getPath(cfg, def.path);
    const plan = planChannel(guild, key, value, channelsOf(guild), cfg);
    if (!plan || plan.existing !== link) throw new Error('Channel availability changed. Review the setting and try again.');
    const { name } = plan;
    const meta = { by: session.user.id, source: 'dashboard' };
    const save = (id) => {
      const current = getPath(ctx.settings.for(guild.id), def.path);
      ctx.settings.set(guild.id, def.path, def.type === 'channels' ? [...new Set([...(Array.isArray(current) ? current : []), id])] : id, meta);
    };
    if (link) {
      save(plan.id);
      return `Linked #${name}. Channel permissions were kept as configured.`;
    }
    const lock = guild.id + ':' + name;
    if (channelCreations.has(lock)) throw new Error('This channel is already being created.');
    channelCreations.add(lock);
    try {
      const me = guild.members.me ?? await guild.members.fetchMe();
      if (!me?.permissions?.has?.(PermissionFlags.ManageChannels)) throw new Error('The bot needs Manage Channels to create a channel.');
      const staffOnly = plan.profile === 'staff';
      const P = PermissionFlags;
      const overwrites = setupChannelPermissions(P, guild, me.id, staffChannelRoles(guild, cfg), staffOnly);
      if (plan.profile === 'readOnly') overwrites[0] = { id: guild.id, type: 0, deny: [P.SendMessages] };
      if (plan.profile === 'inherit') overwrites.shift();
      const channel = await guild.createChannel({
        name, type: ChannelType.GuildText, topic: def.about,
        permissionOverwrites: overwrites,
      });
      if (def.type === 'channel' && getPath(ctx.settings.for(guild.id), def.path) !== value) {
        throw new Error(`Created #${name}, but this setting changed while the channel was being created. Select it manually if you still want to use it.`);
      }
      save(channel.id);
      return `Created #${name} and saved it${staffOnly ? ' as a staff-only channel' : ''}.`;
    } finally {
      channelCreations.delete(lock);
    }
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
      const modules = [
        ['Community', 'Welcome & goodbye', 'Configure messages for member arrivals and departures.', 'welcome', cfg.welcome?.enabled || cfg.goodbye?.enabled],
        ['Community', 'Reaction roles', 'Let members pick roles by reacting to a message.', 'reactionroles', Boolean(ctx.publishRoleMenu)],
        ['Moderation', 'Automod', 'Filter spam, unsafe links, and excessive mentions.', 'moderation', cfg.automod?.enabled],
        ['Moderation', 'Anti-nuke', 'Monitor for destructive changes to the server.', 'moderation', cfg.antinuke?.enabled],
        ['Moderation', 'Tickets', 'Review open tickets and the current panel setup.', 'tickets', cfg.tickets?.enabled],
        ['Moderation', 'Verification', 'Set up the member gate and publish its panel.', 'verification', cfg.verification?.enabled],
        ['Community', 'Leveling', 'Reward members for participating in the server.', 'levels', cfg.leveling?.enabled],
        ['Community', 'Looking for group', 'Let members find others to play with.', 'settings', cfg.lfg?.enabled !== false],
        ['Community', 'Polls & giveaways', 'See active events and their history.', 'events', true],
        ['Community', 'Temporary voice', 'Manage the join-to-create hub and see active voice rooms.', 'voice', cfg.tempVoice?.enabled !== false],
        ['Community', 'Free game alerts', 'Post free-to-keep offers from selected stores.', 'freegames', cfg.freeGames?.enabled],
        ['Automation', 'RSS feeds', 'Send new feed entries to a channel.', 'rss', cfg.rss?.enabled !== false],
        ['Automation', 'Weekly digest', 'Summarize game offers and feed posts.', 'digest', cfg.digest?.enabled !== false],
        ['Automation', 'AI chat', 'Manage where and how the bot replies.', 'ai', cfg.aiChat?.enabled],
      ];
      const targets = new Map([
        ['Welcome & goodbye', (cfg.welcome?.enabled ? [['welcome', cfg.welcome.channel]] : []).concat(cfg.goodbye?.enabled ? [['goodbye', cfg.goodbye.channel]] : [])],
        ['Verification', [['verifychannel', cfg.verification?.channel]]],
        ['Free game alerts', [['freegames', cfg.freeGames?.channel]]],
      ]);
      const setupIssue = (title, enabled) => {
        if (!enabled) return null;
        for (const [key, reference] of targets.get(title) ?? []) {
          const channel = reference && ctx.findChannel(guild, reference);
          if (!channel) return { text: 'Needs a channel', key };
          const bot = guild.members?.me;
          if (bot?.id && bot.roles?.cache) {
            const P = PermissionFlags;
            const bits = channelPermissions({
              guildId: guild.id, everyonePerms: guild.roles?.get?.(guild.id)?.permissions,
              memberRoles: [...bot.roles.cache.values()], memberId: bot.id,
              overwrites: channel.permissionOverwrites?.cache ?? new Map(), adminBit: P.Administrator,
            });
            if ((bits & (P.ViewChannel | P.SendMessages)) !== (P.ViewChannel | P.SendMessages)) return { text: `Bot can’t post in #${channel.name}`, key };
          }
        }
        return null;
      };
      return html`<h1>${guild.name} <span class="glow">overview</span></h1><p class="sub">${guild.memberCount ?? '?'} members · prefix <code>${cfg.prefix}</code></p>
<div class="grid"><div class="stat"><div class="n">${cases.length}</div><div class="l">cases · ${cases.filter((c) => Date.parse(c.at) > week).length} this week</div></div>
<div class="stat"><div class="n">${games.filter((g) => !g.upcoming).length}</div><div class="l">free games posted · 30d</div></div>
<div class="stat"><div class="n">${feeds.length}</div><div class="l">rss feeds</div></div>
<div class="stat"><div class="n">${servers.length ? `${up}/${servers.length}` : '—'}</div><div class="l">game servers online</div></div></div>
<section class="module-browser mt20" aria-labelledby="modules-title"><h2 id="modules-title">Bot modules</h2>
<div class="module-filters" hidden><input type="search" aria-label="Search modules" placeholder="Search modules"><label>Category <select><option value="">All categories</option>${['Moderation', 'Community', 'Automation'].map((category) => html`<option>${category}</option>`)}</select></label><label><input type="checkbox"> Enabled only</label><span role="status"></span></div>
<div class="module-grid">${modules.map(([category, title, description, tab, enabled]) => {
  const issue = setupIssue(title, enabled);
  const target = issue ? `/g/${guild.id}/${tab}#setting-${issue.key}` : `/g/${guild.id}/${tab}`;
  return html`<article class="module-card" data-category="${category}" data-enabled="${enabled ? 'true' : 'false'}"><div class="module-meta"><span>${category}</span><span class="tag ${issue ? 'warn' : enabled ? 'on' : 'off'}">${issue?.text ?? (enabled ? 'Enabled' : 'Off')}</span></div><h3>${title}</h3><p>${description}</p><a href="${target}" aria-label="Configure ${title}">${issue ? 'Review setup' : 'Configure'} →</a></article>`;
})}</div></section>
<script src="/static/overview.js" defer></script>
<div class="mt20">
<div class="panel"><h2>Recent setting changes</h2>${audit.length ? html`<table>${audit.map((e) => {
  const value = auditValue(guild, e.setting, e.value);
  return html`<tr><td>${settingLabel(e.setting)}</td><td>${value.length > 60 ? `${value.slice(0, 57)}…` : value}</td><td class="muted">${e.source}</td></tr>`;
})}</table>` : html`<p class="muted">None yet.</p>`}
<h2 class="mt18">Backups</h2><p class="muted">Nightly local backup on the VPS${off?.enabled ? html` · off-site copy via <b>${off.type}</b>: ${off.last ? html`last ${when(off.last.at)}` : 'none yet'}${off.lastError ? html` <span class="tag bad">failed ${when(off.lastError.at)}</span>` : ''}` : html` · <span class="tag warn">off-site copies not configured</span>`}</p></div></div>`;
    },

    async welcome({ guild, session }) {
      const action = `/g/${guild.id}/settings`;
      return html`<h1>Welcome &amp; goodbye</h1>
<div class="batch-settings" data-action="${action}/batch?back=welcome" data-csrf="${session.csrf}" hidden><span role="status" aria-live="polite"></span><button type="button" class="btn">Save all</button></div><script src="/static/settings.js" defer></script>
<div class="member-panels" data-server="${guild.name}" data-count="${guild.memberCount ?? '?'}">
${[['welcome', 'Welcome', ['welcomeon', 'welcome', 'rules', 'welcomemessage']], ['goodbye', 'Goodbye', ['goodbyeon', 'goodbye', 'goodbyemessage']]].map(([kind, title, keys]) => html`<section class="panel member-editor" data-kind="${kind}"><h2>${title}</h2>
${rowsFor(guild, keys, session.csrf, `${action}?back=welcome`)}
<h3>Message preview</h3><p class="member-preview" data-message-preview></p>
<form class="channel-test member-test" method="post" action="${action}/test-channel?back=welcome" hidden>
<input type="hidden" name="csrf" value="${session.csrf}"><input type="hidden" name="kind" value="${kind}">
<input type="hidden" name="channel"><input type="hidden" name="message"><input type="hidden" name="rules">
<button type="submit" class="btn">Send test message</button><span role="status" aria-live="polite"></span>
</form></section>`)}</div>`;
    },

    async reactionroles({ guild, session }) {
      const menus = Object.values(ctx.roleMenus?.() ?? {}).filter((menu) => menu.guildId === guild.id);
      const roleOptions = rolesOf(guild).map((role) => html`<option value="${role.id}">@${role.name}</option>`);
      const textChannels = channelsOf(guild).filter((channel) => channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement);
      return html`<h1>Reaction roles</h1>
<p class="sub">Let members select roles with emoji reactions.</p>
<section class="panel role-templates" hidden><h2>Choose a starting point</h2><div class="role-template-grid">
${[['existing', 'Use an existing message'], ['new', 'Start from scratch'], ['alerts', 'Game alerts'], ['events', 'Event pings'], ['colors', 'Pick one color']].map(([key, label]) => html`<button type="button" class="btn" data-role-template="${key}">${label}</button>`)}
</div></section>
<div class="cols">
${[['new', 'Post a new menu'], ['existing', 'Use an existing message']].map(([mode, title]) => html`<section class="panel" data-role-editor="${mode}"><h2 tabindex="-1">${title}</h2>
<form class="role-menu-form" method="post" action="/g/${guild.id}/reactionroles">
<input type="hidden" name="csrf" value="${session.csrf}"><input type="hidden" name="mode" value="${mode}">
<label>Channel<select name="channel" required><option value="">Choose a channel</option>${textChannels.map((channel) => html`<option value="${channel.id}">#${channel.name}</option>`)}</select></label>
${mode === 'existing' ? html`<label>Message ID<input type="text" name="message" inputmode="numeric" pattern="[0-9]+" required></label>` : ''}
<label>Menu title<input type="text" name="title" maxlength="100" value="Pick your roles" required></label>
<label class="role-unique"><input type="checkbox" name="unique" value="1"> Allow one role per member</label>
<fieldset><legend>Emoji and role pairs</legend>${[1, 2, 3].map((i) => html`<div class="role-pair"><label>Emoji ${i}<input name="emoji" type="text" maxlength="64" ${i === 1 ? 'required' : ''}></label><label>Role ${i}<select name="role" ${i === 1 ? 'required' : ''}><option value="">Choose a role</option>${roleOptions}</select></label></div>`)}</fieldset>
<button class="btn" type="submit">${mode === 'new' ? 'Post role menu' : 'Attach role menu'}</button>
</form></section>`)}
</div><section class="panel"><h2>Role menus</h2>${menus.length ? html`<table><thead><tr><th>Menu</th><th>Channel</th><th>Roles</th><th>Selection</th></tr></thead><tbody>${menus.map((menu) => html`<tr><td>#${menu.number} · ${menu.title}</td><td>#${chanName(guild, menu.channelId)}</td><td>${menu.roles.length}</td><td>${menu.unique ? 'One role' : 'Multiple roles'}</td></tr>`)}</tbody></table>` : html`<p class="muted">No custom role menus yet.</p>`}</section><script src="/static/role-menus.js" defer></script>`;
    },

    async verification({ guild, session }) {
      const cfg = ctx.settings.for(guild.id);
      const channel = ctx.findChannel(guild, cfg.verification?.channel);
      const role = cfg.roles?.member && ctx.findRole(guild, cfg.roles.member);
      const preview = ctx.verificationPanelPreview?.();
      const ready = cfg.verification?.enabled && channel?.type === ChannelType.GuildText && role && preview;
      return html`<h1>Verification</h1><section class="panel"><h2>Member gate</h2>
${rowsFor(guild, ['verification', 'verifychannel'], session.csrf, `/g/${guild.id}/settings?back=verification`)}
<p>Role after verification: ${role ? `@${role.name}` : 'No member role configured'} · <a href="/g/${guild.id}/settings#setting-memberrole">Edit member role</a></p></section>
<section class="panel"><h2>Review verification panel</h2>
${preview ? html`<div class="ticket-panel-preview"><strong>Welcome to ${guild.name}!</strong><p>${preview.message}</p><p>${preview.emoji} · By reacting you agree to follow the server rules.</p></div>` : ''}
${ready ? html`<form class="mt14" method="post" action="/g/${guild.id}/verification/panel"><input type="hidden" name="csrf" value="${session.csrf}"><input type="hidden" name="channel" value="${channel.id}"><input type="hidden" name="role" value="${role.id}"><button class="btn">Post panel in #${channel.name}</button></form>`
  : html`<p class="muted">Enable verification and configure a text channel and member role before posting.</p>`}</section>`;
    },

    async moderation({ guild, session, url }) {
      const cfg = ctx.settings.for(guild.id);
      const action = `/g/${guild.id}/settings?back=moderation`;
      const path = `/g/${guild.id}/moderation`;
      const requested = url.searchParams.get('section');
      const section = ['activity', 'commands'].includes(requested) ? requested : 'settings';
      const header = html`<h1>Moderation &amp; security</h1>${moduleTabs(path, section)}`;

      if (section === 'activity') {
        const recent = (ctx.cases?.file?.data?.cases ?? []).filter((entry) => entry.guildId === guild.id).slice(-10).reverse();
        return html`${header}<section class="panel"><h2>Recent cases</h2>
${recent.length ? html`<table><thead><tr><th scope="col">Case</th><th scope="col">Member</th><th scope="col">Moderator</th><th scope="col">Reason</th><th scope="col">When</th></tr></thead><tbody>${recent.map((entry) => html`<tr><td>#${entry.id} · ${entry.type}</td><td>${userName(guild, entry.userId)}</td><td>${userName(guild, entry.moderatorId)}</td><td>${entry.reason}</td><td>${when(entry.at)}</td></tr>`)}</tbody></table>` : html`<p class="muted">No cases yet.</p>`}
<div class="module-links"><a href="/g/${guild.id}/cases">All cases →</a><a href="/g/${guild.id}/logs">Bot logs →</a><a href="/g/${guild.id}/audit">Settings audit →</a></div></section>`;
      }

      if (section === 'commands') {
        const names = ['warn', 'timeout', 'mute', 'kick', 'ban', 'case', 'raidmode', 'lockdown', 'unlock'];
        const commands = names.map((name) => ctx.commands?.get(name)).filter(Boolean);
        return html`${header}<section class="panel"><h2>Moderation commands</h2>
${commands.length ? html`<div class="module-command-list">${commands.map((command) => html`<div class="module-command"><div><code>${cfg.prefix ?? '!'}${command.usage ?? command.name}</code><p>${command.description}</p></div><button type="button" class="btn small" data-copy-command hidden>Copy</button></div>`)}</div><p role="status" aria-live="polite"></p><script src="/static/commands.js" defer></script>` : html`<p class="muted">No moderation commands are registered.</p>`}</section>`;
      }

      const groups = [
        ['Automod', cfg.automod?.enabled, ['automod', 'maxmentions', 'maxlines', 'invites', 'antieveryone', 'linkscan', 'automodlog']],
        ['Raid and account protection', cfg.raid?.enabled !== false, ['raid', 'raidchannels', 'altdetection', 'newaccountdays']],
        ['Staff abuse and traps', cfg.antinuke?.enabled, ['antinuke', 'honeypot', 'honeypotchannel', 'honeypotaction']],
      ];
      return html`${header}
${groups.map(([title, active, keys]) => html`<details class="panel"><summary>${title} · ${active ? 'Enabled' : 'Off'}</summary>${rowsFor(guild, keys.filter((key) => Object.hasOwn(SETTABLE, key)), session.csrf, action)}</details>`)}`;
    },

    async tickets({ guild, session }) {
      const cfg = ctx.settings.for(guild.id);
      const categories = ctx.ticketPanelCategories?.() ?? cfg.tickets?.categories ?? [];
      const open = Object.values(ctx.supportThreads?.() ?? {}).filter((entry) => entry.guildId === guild.id && entry.kind === 'ticket' && !entry.closed);
      return html`<h1>Tickets</h1><section class="panel"><h2>Panel setup</h2>
${rowsFor(guild, ['tickets'], session.csrf, `/g/${guild.id}/settings?back=tickets`)}
${cfg.tickets?.enabled && ctx.postTicketPanel ? html`<form class="ticket-wizard" method="post" action="/g/${guild.id}/tickets/panel">
<input name="csrf" type="hidden" value="${session.csrf}"><p class="muted" data-step-count hidden></p>
<fieldset data-ticket-step><legend>Staff access</legend><label>Staff roles<select name="staffRole" multiple required>${rolesOf(guild).map((role) => html`<option value="${role.id}" ${cfg.roles?.staff?.includes(role.name) ? 'selected' : ''}>@${role.name}</option>`)}</select></label><p class="muted">Members with these roles are invited to new ticket threads.</p></fieldset>
<fieldset data-ticket-step><legend>Categories and channel</legend><div class="checks">${categories.map((category) => html`<label><input type="checkbox" name="category" value="${category.emoji}" data-caption="${category.emoji} ${category.name}${category.description ? `: ${category.description}` : ''}" checked> ${category.emoji} ${category.name}</label>`)}</div>
<label>Panel channel<select name="channel" required><option value="">Choose a text channel</option>${channelsOf(guild).filter((channel) => channel.type === ChannelType.GuildText).map((channel) => html`<option value="${channel.id}">#${channel.name}</option>`)}</select></label>
<label>Ticket log channel (optional)<select name="logChannel"><option value="">Use default moderation log</option>${channelsOf(guild).filter((channel) => channel.type === ChannelType.GuildText).map((channel) => html`<option value="${channel.id}">#${channel.name}</option>`)}</select></label><p class="muted">A custom ticket log must deny channel visibility to @everyone and limit channel access to the selected staff roles and the bot.</p></fieldset>
<fieldset data-ticket-step><legend>Review panel</legend><div class="ticket-panel-preview"><strong>🎫 Need help from staff?</strong><p>React below to open a private ticket.</p><ul data-panel-categories></ul></div><p data-panel-destination></p><p data-panel-roles></p><p data-panel-log></p></fieldset>
<p role="status" aria-live="polite"></p><div class="wizard-actions"><button class="btn" type="button" data-previous hidden>Back</button><button class="btn" type="button" data-next hidden>Continue</button><button type="submit" class="btn" data-publish>Post ticket panel</button></div>
</form><script src="/static/ticket-wizard.js" defer></script>` : html`<p class="muted">${cfg.tickets?.enabled ? 'Ticket panel posting is unavailable.' : 'Enable tickets to set up a panel.'}</p>`}</section>
<section class="panel"><h2>Open tickets</h2>${open.length ? html`<table><thead><tr><th>Category</th><th>Member</th><th>Opened</th></tr></thead><tbody>${open.map((entry) => html`<tr><td>${entry.category ?? 'Support'}</td><td>${userName(guild, entry.userId)}</td><td>${when(entry.openedAt)}</td></tr>`)}</tbody></table>` : html`<p class="muted">No open tickets.</p>`}</section>`;
    },

    async events({ guild, session }) {
      const polls = ctx.listPolls?.(guild.id) ?? [];
      const giveaways = ctx.listGiveaways?.(guild.id) ?? [];
      const table = (items, empty) => items.length ? html`<table><thead><tr><th>Event</th><th>Channel</th><th>Deadline</th></tr></thead><tbody>${items.map((item) => html`<tr><td>${item.question ?? item.prize}</td><td>#${chanName(guild, item.channelId)}</td><td>${when(item.endsAt ?? item.endAt)}</td></tr>`)}</tbody></table>` : html`<p class="muted">${empty}</p>`;
      return html`<h1>Polls &amp; giveaways</h1>
${ctx.publishDashboardPoll ? html`<details class="panel"><summary>Create a poll</summary><form class="poll-composer" method="post" action="/g/${guild.id}/events/poll"><input type="hidden" name="csrf" value="${session.csrf}">
<label>Question<input name="question" type="text" maxlength="250" required></label>
<label>Channel<select name="channel" required><option value="">Choose a text channel</option>${channelsOf(guild).filter((channel) => channel.type === ChannelType.GuildText).map((channel) => html`<option value="${channel.id}">#${channel.name}</option>`)}</select></label>
<label>Duration in minutes (optional)<input name="minutes" type="number" min="1" max="${MAX_POLL_MS / 60000}" step="1"><small>Leave blank to close it manually.</small></label>
<fieldset><legend>Options</legend><p class="muted">Leave all options blank for Yes and No.</p><div class="poll-options">${Array.from({ length: 10 }, (_, i) => html`<label>Option ${i + 1}<input name="option" type="text" maxlength="100"></label>`)}</div></fieldset>
<button class="btn" type="submit">Publish poll</button></form></details>` : ''}
<div class="cols">
${[['Polls', polls], ['Giveaways', giveaways]].map(([title, items]) => html`<section class="panel"><h2>${title}</h2><h3>Active</h3>${table(items.filter((item) => !item.ended), 'None running.')}
<details class="mt18"><summary>History</summary>${table(items.filter((item) => item.ended).reverse(), 'Nothing completed yet.')}</details></section>`)}
</div>`;
    },

    async voice({ guild, session }) {
      const voice = ctx.voiceOverview?.(guild);
      const cfg = ctx.settings.for(guild.id);
      if (!voice) return html`<h1>Temporary voice</h1><p class="muted">Temporary voice is unavailable.</p>`;
      const commands = ['room', 'tempvoice'].map((name) => ctx.commands?.get(name)).filter(Boolean);
      return html`<h1>Temporary voice</h1><p class="sub">Members join the hub to get a voice room of their own.</p>
<div class="cols"><section class="panel"><h2>Join-to-create hub</h2>
${rowsFor(guild, ['tempvoice'], session.csrf, `/g/${guild.id}/settings?back=voice`)}
<dl><dt>Hub</dt><dd>${voice.channel?.name ?? voice.hub}${voice.channel ? '' : ' · Missing'}</dd>
<dt>Room name template</dt><dd><code>${voice.name}</code></dd>
<dt>Cleanup</dt><dd>Rooms are removed after they stay empty for ${voice.graceMs / 1000} seconds.</dd></dl>
${voice.channel ? '' : html`<form method="post" action="/g/${guild.id}/voice/hub"><input type="hidden" name="csrf" value="${session.csrf}"><button class="btn">Create voice hub</button></form>`}</section>
<section class="panel"><h2>Room commands</h2><div class="module-command-list">${commands.map((command) => html`<div class="module-command"><div><code>${cfg.prefix ?? '!'}${command.usage ?? command.name}</code><p>${command.description}</p></div><button type="button" class="btn small" data-copy-command hidden>Copy</button></div>`)}</div><p role="status" aria-live="polite"></p><script src="/static/commands.js" defer></script></section></div>
<section class="panel"><h2>Active rooms</h2>${voice.rooms.length ? html`<table><thead><tr><th scope="col">Room</th><th scope="col">Owner</th><th scope="col">Created</th></tr></thead><tbody>${voice.rooms.map((room) => html`<tr><td>${room.name}</td><td>${userName(guild, room.ownerId)}</td><td>${when(room.createdAt)}</td></tr>`)}</tbody></table>` : html`<p class="muted">No temporary rooms are active.</p>`}</section>`;
    },

    async levels({ guild, session, url }) {
      const cfg = ctx.settings.for(guild.id);
      const requested = url.searchParams.get('section');
      const section = ['activity', 'commands'].includes(requested) ? requested : 'settings';
      const header = html`<h1>Levels</h1>${moduleTabs(`/g/${guild.id}/levels`, section)}`;
      if (section === 'activity') {
        const ranks = ctx.levelLeaderboard?.(guild.id) ?? [];
        return html`${header}<section class="panel"><h2>Leaderboard</h2>${ranks.length ? html`<table><thead><tr><th scope="col">Rank</th><th scope="col">Member</th><th scope="col">Level</th><th scope="col">XP</th></tr></thead><tbody>${ranks.map((rank, index) => html`<tr><td>${index + 1}</td><td>${userName(guild, rank.userId)}</td><td>${rank.level}</td><td>${rank.xp}</td></tr>`)}</tbody></table>` : html`<p class="muted">No XP recorded yet.</p>`}</section>`;
      }
      if (section === 'commands') {
        const commands = ['rank', 'leaderboard'].map((name) => ctx.commands?.get(name)).filter(Boolean);
        return html`${header}<section class="panel"><h2>Level commands</h2>${commands.map((command) => html`<div class="module-command"><div><code>${cfg.prefix ?? '!'}${command.usage}</code><p>${command.description}</p></div><button type="button" class="btn small" data-copy-command hidden>Copy</button></div>`)}<p role="status" aria-live="polite"></p><script src="/static/commands.js" defer></script></section>`;
      }
      const rewards = cfg.leveling?.rewards ?? [];
      return html`${header}<section class="panel"><h2>XP settings</h2>
${ctx.levelLeaderboard ? rowsFor(guild, ['leveling', 'levelannounce', 'levelignore'], session.csrf, `/g/${guild.id}/settings?back=levels`) : html`<p class="muted">Leveling was disabled when the bot started. Enable it in the bot configuration before managing it here.</p>`}</section>
<section class="panel"><h2>Role rewards</h2>${rewards.length ? html`<ul>${rewards.map((reward) => html`<li>Level ${reward.level} · @${reward.role}</li>`)}</ul>` : html`<p class="muted">No role rewards configured.</p>`}</section>`;
    },

    async settings({ guild, session }) {
      const action = `/g/${guild.id}/settings`;
      return html`<h1>Bot <span class="glow">settings</span></h1><p class="sub">The same settings as <code>!set</code>. Every change is logged in the settings audit and the mod log.</p>
<div class="batch-settings" data-action="${action}/batch" data-csrf="${session.csrf}" hidden><span role="status" aria-live="polite"></span><button type="button" class="btn">Save all</button></div><script src="/static/settings.js" defer></script>
<details class="panel"><summary>Test a channel</summary>
<p class="muted">Send one test message as the bot to the selected channel.</p>
<form class="inline-form channel-test" method="post" action="${action}/test-channel">
<input type="hidden" name="csrf" value="${session.csrf}">
<label>Channel <select name="channel" required><option value="">Choose a channel</option>${channelsOf(guild).filter((channel) => channel.type !== ChannelType.GuildForum).map((channel) => html`<option value="${channel.id}">#${channel.name}</option>`)}</select></label>
<button type="submit" class="btn">Send test message</button><span role="status" aria-live="polite"></span>
</form></details>
${SECTIONS.map(([title, test]) => html`<div class="panel settings-section"><h2>${title}</h2><div class="settings-grid">${rowsFor(guild, Object.keys(SETTABLE).filter((k) => test(k, SETTABLE[k])), session.csrf, action)}</div></div>`)}`;
    },

    async freegames({ guild, session }) {
      const cfg = ctx.settings.for(guild.id).freeGames ?? {};
      const stores = cfg.stores ?? [];
      const menuChannelId = ctx.findChannel(guild, cfg.channel)?.id;
      const hist = (ctx.freeGames?.store?.data?.history ?? []).filter((h) => h.guildId === guild.id).slice(-25).reverse();
      const upcoming = ctx.freeGames?.latest?.upcoming ?? [];
      const action = `/g/${guild.id}/settings?back=freegames`;
      return html`<h1>Free game <span class="glow">alerts</span></h1><p class="sub">Posts free-to-keep games from Epic, Steam, GOG and more. Checked every ${cfg.pollMinutes ?? 30} minutes.</p>
<div class="panel"><h2>Alert settings</h2>${rowsFor(guild, ['freegameson', 'freegames', 'freegamesping', 'freegamesupcoming'], session.csrf, action)}
<form method="post" action="/g/${guild.id}/freegames/stores" class="row"><input type="hidden" name="csrf" value="${session.csrf}"><div class="k">Stores to follow</div>
<div class="checks"><label><input type="checkbox" name="store" value="all" ${stores.includes('all') ? 'checked' : ''}> all</label>${Object.entries(STORES).map(([k, n]) => html`<label><input type="checkbox" name="store" value="${k}" ${stores.includes(k) ? 'checked' : ''}> ${n}</label>`)}</div>
<div class="actions"><button class="btn small">Save</button></div></form></div>
<div class="cols"><div class="panel"><h2>Actions</h2><form method="post" action="/g/${guild.id}/freegames/check" class="inline-form"><input type="hidden" name="csrf" value="${session.csrf}"><button class="btn">⟳ Check stores now</button></form>
<form method="post" action="/g/${guild.id}/freegames/rolemenu" class="inline-form mt16"><input type="hidden" name="csrf" value="${session.csrf}"><label>Post the store ping-role menu in<select name="channel" required><option value="">Choose a channel</option>${channelsOf(guild).filter((c) => c.type !== ChannelType.GuildForum).map((c) => html`<option value="${c.id}" ${c.id === menuChannelId ? 'selected' : ''}>#${c.name}</option>`)}</select></label><button class="btn mag">Post menu</button></form></div>
<div class="panel"><h2>Next on Epic</h2>${upcoming.length ? html`<table>${upcoming.map((u) => html`<tr><td><a href="${u.url}" target="_blank" rel="noopener noreferrer">${u.title}</a></td><td class="muted">${when(u.startsAt)}</td></tr>`)}</table>` : html`<p class="muted">Nothing announced yet.</p>`}</div></div>
<div class="panel"><h2>Recently posted</h2>${hist.length ? html`<table><tr><th>Game</th><th>Store</th><th>Posted</th><th></th></tr>${hist.map((h) => html`<tr><td>${h.upcoming ? '🔜 ' : ''}<a href="${h.url}" target="_blank" rel="noopener noreferrer">${h.title}</a></td><td>${h.store}</td><td class="muted">${when(h.at)}</td><td>${h.messageId ? html`<a href="${ctx.messageUrl(guild.id, h.channelId, h.messageId)}" target="_blank" rel="noopener noreferrer">jump ↗</a>` : ''}</td></tr>`)}</table>` : html`<p class="muted">Nothing posted yet.</p>`}</div>`;
    },

    async rss({ guild, session }) {
      const feeds = ctx.rss?.feedsOf(guild.id) ?? [];
      return html`<h1>RSS <span class="glow">feeds</span></h1><p class="sub">New posts from any RSS/Atom feed, including Steam patch notes.</p>
<div class="panel"><h2>Feeds (${feeds.length})</h2>${feeds.length ? html`<table><tr><th>Name</th><th>Channel</th><th>Last post</th><th>Health</th><th></th></tr>${feeds.map((f) => html`<tr><td><b>${f.name ?? f.title ?? 'Feed'}</b><br><span class="mono muted">${f.url}</span></td><td>#${chanName(guild, f.channelId)}</td>
<td>${f.lastPost ? html`${f.lastPost.messageId ? html`<a href="${ctx.messageUrl(guild.id, f.lastPost.channelId, f.lastPost.messageId)}" target="_blank" rel="noopener noreferrer">${f.lastPost.title}</a>` : f.lastPost.title}<br><span class="muted">${when(f.lastPost.at)}</span>` : html`<span class="muted">—</span>`}</td>
<td>${f.failures ? html`<span class="tag bad">${f.failures} errors</span>` : html`<span class="tag on">ok</span>`}${f.lastOk ? html`<br><small>Last successful check · ${when(f.lastOk)}</small>` : ''}${f.lastError ? html`<br><small>${f.lastError}</small>` : ''}</td>
<td><form method="post" action="/g/${guild.id}/rss/remove"><input type="hidden" name="csrf" value="${session.csrf}"><input type="hidden" name="id" value="${f.id}"><button class="btn small danger">Remove</button></form></td></tr>`)}</table>` : html`<p class="muted">No feeds yet.</p>`}</div>
<div class="cols"><div class="panel"><h2>Add a feed</h2><form class="feed-form" method="post" action="/g/${guild.id}/rss/add" data-inspect="/g/${guild.id}/rss/inspect"><input type="hidden" name="csrf" value="${session.csrf}">
<label>Feed URL<input type="url" name="url" required maxlength="2048" placeholder="https://…/feed.xml"></label>
<button class="btn" type="button" data-check-feed hidden>Check feed</button><div class="feed-check" role="status" aria-live="polite" hidden></div>
<div class="inline-form"><label>Channel${channelSelect(guild, 'channel')}</label><label>Name (optional)<input type="text" name="name" maxlength="80"></label><button class="btn" type="submit">Add feed</button></div></form>
<script src="/static/rss.js" defer></script></div>
<div class="panel"><h2>Steam patch notes</h2><form method="post" action="/g/${guild.id}/rss/preset" class="inline-form"><input type="hidden" name="csrf" value="${session.csrf}">
<label>Game<select name="preset">${Object.entries(STEAM_PRESETS).map(([k, p]) => html`<option value="${k}">${p.name}</option>`)}</select></label><label>Channel${channelSelect(guild, 'channel', [/patch|update/, /news/, /^announcements?$/, /announce/])}</label><button class="btn mag">Add preset</button></form></div></div>`;
    },

    async status({ guild, session }) {
      const ss = ctx.serverStatus;
      const servers = ss?.serversOf(guild.id) ?? [];
      const panel = ss?.panelOf(guild.id);
      const o = ss?.options() ?? {};
      const postedChannel = guild.channels.get(panel?.channelId);
      const configuredChannel = ctx.findChannel(guild, o.channel ?? 'server-status');
      const destination = isPostableChannel(postedChannel) ? postedChannel : configuredChannel;
      return html`<h1>Game server <span class="glow">status</span></h1><p class="sub">The panel refreshes every ${o.intervalMinutes ?? 2} minutes. ${panel && postedChannel ? html`<a href="${ctx.messageUrl(guild.id, panel.channelId, panel.messageId)}" target="_blank" rel="noopener noreferrer">Open the panel in #${postedChannel.name} ↗</a>` : html`<span class="tag warn">${panel ? 'panel channel missing' : 'no panel posted yet'}</span>`}</p>
<div class="panel"><h2>Servers</h2>${servers.length ? html`<table><tr><th>Server</th><th>Address</th><th>State</th><th>Players</th><th></th></tr>${servers.map((s) => { const r = ss.results[s.id]; return html`<tr><td><b>${s.name}</b> <span class="mono muted">#${s.id}</span></td><td class="mono">${s.type} ${s.url ?? `${s.host}:${s.port}`}</td>
<td><span class="dot ${!r ? 'idle' : r.online ? 'up' : 'down'}"></span>${!r ? 'checking' : r.online ? `online${r.ping != null ? ` · ${r.ping} ms` : ''}` : `offline${r.error ? ` · ${r.error}` : ''}`}</td><td>${r?.players != null ? `${r.players}${r.maxPlayers ? `/${r.maxPlayers}` : ''}` : '—'}</td>
<td><form method="post" action="/g/${guild.id}/status/remove"><input type="hidden" name="csrf" value="${session.csrf}"><input type="hidden" name="id" value="${s.id}"><button class="btn small danger">Remove</button></form></td></tr>`; })}</table>` : html`<p class="muted">No game servers yet.</p>`}</div>
<div class="cols"><div class="panel"><h2>Add a server</h2><form method="post" action="/g/${guild.id}/status/add" class="inline-form"><input type="hidden" name="csrf" value="${session.csrf}">
<label>Name<input type="text" name="name" maxlength="60" required placeholder="ARK PvE"></label><label>Type<select name="type">${Object.keys(STATUS_TYPES).map((t) => html`<option value="${t}">${t}</option>`)}</select></label><label>Address<input type="text" name="address" required placeholder="host:port or URL"></label><button class="btn">Add</button></form>
<p class="muted mt12">a2s = Steam query port (ARK, most Steam servers) · palworld = REST API port 8212, password in the bot's .env as PALWORLD_ADMIN_PASSWORD · tcp = port check · http = URL check (Dune: Awakening is hosted by Funcom, so only http/tcp checks work).</p></div>
<div class="panel"><h2>Panel</h2><form method="post" action="/g/${guild.id}/status/panel" class="inline-form"><input type="hidden" name="csrf" value="${session.csrf}"><label>Post (or re-post) the panel in<select name="channel" required><option value="">Choose a channel</option>${channelsOf(guild).filter(isPostableChannel).map((c) => html`<option value="${c.id}" ${c.id === destination?.id ? 'selected' : ''}>#${c.name}</option>`)}</select></label><button class="btn mag">Post panel</button></form></div></div>`;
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

    async logs({ guild, session }) {
      const list = ctx.logbook?.list(guild.id, 100) ?? [];
      const cfg = ctx.settings.for(guild.id);
      const defaultLog = cfg.logging?.channel ?? getPath(cfg, SETTABLE.modlog.path);
      const main = defaultLog && ctx.findChannel(guild, defaultLog);
      const chat = cfg.logging?.messageChannel && ctx.findChannel(guild, cfg.logging.messageChannel);
      const routes = cfg.logging?.routes ?? {};
      const routeChannel = (category) => category && routes[category] && ctx.findChannel(guild, routes[category]);
      const destination = (value) => {
        const channel = ctx.findChannel(guild, value);
        return channel ? `#${channel.name}` : value ? `Missing channel (${value})` : 'No channel set';
      };
      return html`<h1>Bot <span class="glow">logs</span></h1><p class="sub">The latest ${list.length} cards the bot sent to its log channels.${list.some((e) => e.posted === false) ? html` <span class="tag warn">some weren't delivered: check the log channel settings</span>` : ''}</p>
<details class="panel"><summary>Log destinations</summary><p>Default moderation log: <strong>${destination(defaultLog)}</strong></p>
<form class="inline-form" method="post" action="/g/${guild.id}/settings/test-channel?back=logs"><input type="hidden" name="csrf" value="${session.csrf}"><label>Test destination<select name="channel" required><option value="">Choose a channel</option>${channelsOf(guild).filter((channel) => channel.type !== ChannelType.GuildForum).map((channel) => html`<option value="${channel.id}" ${main?.id === channel.id ? 'selected' : ''}>#${channel.name}</option>`)}</select></label><button class="btn">Send test message</button></form>
<table><thead><tr><th scope="col">Event</th><th scope="col">Destination</th></tr></thead><tbody>${Object.values(SETTABLE).filter((def) => def.path.startsWith('logging.routes.')).map((def) => {
  const category = def.path.split('.').at(-1);
  const configured = routeChannel(category);
  const effective = configured || routeChannel(LOG_FALLBACK[category]) || (['messages', 'voice'].includes(category) && chat) || main;
  return html`<tr><td>${def.about.replace(/^log: /, '')}</td><td>${effective ? `#${effective.name}` : 'No channel set'}${!configured && effective ? html` <small class="muted">Fallback</small>` : ''}</td></tr>`;
})}</tbody></table><p><a href="/g/${guild.id}/settings">Edit log channels or send a test message →</a></p></details>
<details class="panel"><summary>Log exceptions</summary>
${rowsFor(guild, ['logignore'], session.csrf, `/g/${guild.id}/settings?back=logs`)}
<p class="muted">The bot skips its own log destinations automatically.</p></details>
<div class="panel">${list.length ? html`<table><tr><th>When</th><th>Channel</th><th>Entry</th></tr>${list.map((e) => html`<tr><td class="muted nowrap">${when(e.at)}</td><td class="mono">#${ctx.findChannel(guild, e.channel)?.name ?? e.channel}${e.posted === false ? html`<br><span class="tag warn" title="the channel is missing or the bot can't post there">not delivered</span>` : ''}</td><td><b>${e.title}</b><div>${md(e.description, namesOf(guild))}</div>${e.fields?.length ? html`<div class="muted">${e.fields.map((f, i) => html`${i ? ' · ' : ''}${f.name}: ${md(f.value, namesOf(guild))}`)}</div>` : ''}</td></tr>`)}</table>` : html`<p class="muted">Nothing logged yet.</p>`}</div>`;
    },

    async audit({ guild, session, url }) {
      const actorName = (id) => id === session.user.id
        ? session.user.global_name ?? session.user.username
        : userName(guild, id);
      const query = url.searchParams.get('q')?.trim() ?? '';
      const setting = url.searchParams.get('setting')?.trim() ?? '';
      const actor = url.searchParams.get('actor')?.trim() ?? '';
      const since = url.searchParams.get('since') ?? '';
      const list = (ctx.settingsAudit?.list(guild.id, 200) ?? []).filter((entry) =>
        (!query || [entry.setting, settingLabel(entry.setting), actorName(entry.by), entry.by, entry.source].some((value) => String(value ?? '').toLowerCase().includes(query.toLowerCase())))
        && [entry.setting, settingLabel(entry.setting)].some((value) => value.toLowerCase().includes(setting.toLowerCase()))
        && (!actor || [actorName(entry.by), entry.by].some((value) => String(value).toLowerCase().includes(actor.toLowerCase())))
        && (!since || entry.at.slice(0, 10) >= since));
      const groups = new Map();
      for (const [index, entry] of list.entries()) {
        const key = entry.batchId ? `batch:${entry.batchId}` : `entry:${index}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(entry);
      }
      const columns = html`<colgroup><col class="audit-when"><col class="audit-setting"><col class="audit-change"><col class="audit-actor"><col class="audit-source"></colgroup>
<thead><tr><th scope="col">When</th><th scope="col">Setting</th><th scope="col">Change</th><th scope="col">By</th><th scope="col">Via</th></tr></thead>`;
      const change = (e) => html`<tr class="audit-entry" data-day="${e.at.slice(0, 10)}"><td class="muted">${when(e.at)}</td><td>${settingLabel(e.setting)}</td><td>${auditValue(guild, e.setting, e.old)} → <b>${auditValue(guild, e.setting, e.value)}</b>${e.reset ? html` <span class="tag off">reset</span>` : ''}</td><td>${actorName(e.by)}</td><td>${e.source}</td></tr>`;
      const rows = [...groups.values()].map((entries) => {
        const [first] = entries;
        if (!first.batchId) return change(first);
        return html`<tr class="audit-batch-row"><td colspan="5"><details class="audit-batch"><summary><span>${when(first.at)}</span><span>Saved settings</span><span>${entries.length} ${entries.length === 1 ? 'change' : 'changes'}</span><span>${actorName(first.by)}</span><span>${first.source}</span></summary>
<table class="audit-table audit-batch-table">${columns}<tbody>${entries.map(change)}</tbody></table></details></td></tr>`;
      });
      return html`<h1>Settings <span class="glow">audit</span></h1><p class="sub">Every change from <code>!set</code>, <code>!autosetup</code>, other commands and this dashboard.</p>
<form class="panel audit-search" method="get"><div class="inline-form audit-filters"><label>Search history<input type="text" name="q" value="${query}" placeholder="Setting, user, or source"></label><div class="audit-filter-actions"><button class="btn" type="submit">Apply filters</button><a href="/g/${guild.id}/audit">Clear</a></div></div>
<details ${setting || actor || since ? 'open' : ''}><summary>More filters</summary><div class="inline-form audit-filters"><label>Setting<input type="text" name="setting" value="${setting}"></label><label>Changed by<input type="text" name="actor" value="${actor}"></label><label>Since (UTC)<input type="date" name="since" value="${since}"></label></div></details></form>
<div class="panel">${list.length ? html`<table class="audit-table">${columns}<tbody>${rows}</tbody></table>` : html`<p class="muted">No matching changes.</p>`}</div>`;
    },
  };

  // ---------------- actions (POST) ----------------
  function parseDashboardSetting(guild, form) {
    const key = form.get('key');
    const def = ALL_DEFS[key];
    if (!Object.hasOwn(ALL_DEFS, key)) throw new Error('unknown setting');
    if (form.get('op') === 'reset') return { path: def.path, reset: true, message: `${key} reset to the default` };
    let raw;
    if (def.type === 'bool') raw = form.getAll('value').at(-1) ?? 'off';
    else if (def.type === 'channels' || def.type === 'roles') {
      const ids = form.getAll('value').filter(Boolean);
      if (!ids.length) return { path: def.path, value: [], reset: false, message: `${key} cleared` };
      raw = ids.map((id) => (def.type === 'channels' ? `<#${id}>` : `<@&${id}>`)).join(' ');
    } else raw = form.get('value') ?? '';
    if (def.type === 'channel' && /^\d+$/.test(raw)) raw = `<#${raw}>`;
    if (def.type === 'role' && /^\d+$/.test(raw)) raw = `<@&${raw}>`;
    if (key === 'aichat' && /^on$/i.test(raw) && !ctx.aiChat?.ready?.()) throw new Error('AI chat needs AI_CHAT_API_KEY in the bot\'s .env first');
    if (!String(raw).trim()) return { path: def.path, reset: true, message: `${key} reset to the default` };
    const r = parseSetting(def, raw, guild);
    if (r.error) throw new Error(r.error.replace(/`/g, ''));
    if (key === 'prefix' && (r.value.length > 3 || /\s/.test(r.value))) throw new Error('the prefix must be 1-3 characters with no spaces');
    if (def.type === 'number' && (key === 'aicooldown' ? r.value < 5 : false)) throw new Error('cooldown must be at least 5 seconds');
    const shown = def.type === 'channel' ? ctx.findChannel(guild, r.value)?.name ?? r.value
      : def.type === 'channels' ? r.value.map((v) => ctx.findChannel(guild, v)?.name ?? v).join(', ') : showValue(r.value);
    return { path: def.path, value: r.value, reset: false, message: `${key} → ${def.type === 'channels' && !shown ? '(none)' : shown}` };
  }

  const actions = {
    async 'verification/panel'({ guild, session, form }) {
      const P = PermissionFlags;
      const owner = guild.ownerId === session.user.id;
      const member = owner ? null : await guild.members.fetch(session.user.id, { force: true });
      if (!owner && !member?.permissions?.has?.(P.ManageRoles)) throw new Error('You need Manage Roles to post the verification panel.');
      const bot = guild.members.me ?? await guild.members.fetchMe();
      const cfg = ctx.settings.for(guild.id);
      const channel = ctx.findChannel(guild, cfg.verification?.channel);
      const role = cfg.roles?.member && ctx.findRole(guild, cfg.roles.member);
      if (!cfg.verification?.enabled || !ctx.postVerificationPanel || channel?.type !== ChannelType.GuildText || channel.id !== form.get('channel') || !role || role.id !== form.get('role')) {
        throw new Error('Verification setup changed or is incomplete. Review the channel and member role.');
      }
      if (!verificationRoleIsSafe(guild, role, P)
          || (!owner && role.position >= ctx.highestPosition(member)) || !bot?.permissions?.has?.(P.ManageRoles)
          || role.position >= ctx.highestPosition(bot)) throw new Error('Choose an ordinary member role below the bot and your highest role.');
      const permissionsIn = (user) => channelPermissions({
        guildId: guild.id, everyonePerms: guild.roles.get(guild.id)?.permissions,
        memberRoles: [...(user.roles?.cache?.values?.() ?? [])], memberId: user.id,
        overwrites: channel.permissionOverwrites?.cache ?? new Map(), adminBit: P.Administrator,
      });
      if (!owner && !(permissionsIn(member) & P.ViewChannel)) throw new Error('You need permission to view the verification channel.');
      const required = P.ViewChannel | P.SendMessages | P.EmbedLinks | P.AddReactions | P.ReadMessageHistory;
      if ((permissionsIn(bot) & required) !== required) throw new Error('The bot needs permission to view the channel, read history, post embeds, and add reactions.');
      if (!lim.heavy.allow(`verification-panel:${guild.id}`)) throw new Error('Too many verification panels posted. Wait a minute and try again.');
      await ctx.postVerificationPanel(guild, channel.id, role.id);
      return ['verification', `Verification panel posted in #${channel.name}.`];
    },
    async 'events/poll'({ guild, session, form }) {
      if (!ctx.publishDashboardPoll) throw new Error('Poll publishing is unavailable.');
      const P = PermissionFlags;
      const channel = guild.channels?.get?.(form.get('channel'));
      if (channel?.type !== ChannelType.GuildText) throw new Error('Choose a text channel in this server.');
      if (guild.ownerId !== session.user.id) {
        const member = await guild.members.fetch(session.user.id, { force: true });
        const bits = channelPermissions({
          guildId: guild.id, everyonePerms: guild.roles.get(guild.id)?.permissions,
          memberRoles: [...(member?.roles?.cache?.values?.() ?? [])], memberId: session.user.id,
          overwrites: channel.permissionOverwrites?.cache ?? new Map(), adminBit: P.Administrator,
        });
        const required = P.ViewChannel | P.SendMessages | P.ManageMessages;
        if (!member || (bits & required) !== required) throw new Error('You need permission to view, post and manage messages in the poll channel.');
      }
      const duration = form.get('minutes')?.trim();
      if (duration && (!/^\d+$/.test(duration) || Number(duration) < 1 || Number(duration) > MAX_POLL_MS / 60000)) throw new Error('Choose a duration between one minute and 30 days.');
      const parsed = pollFromFields(form.get('question') ?? '', form.getAll('option').map((option) => option.trim()).filter(Boolean), duration ? Number(duration) * 60000 : null);
      if (parsed.error) throw new Error(parsed.error);
      if (!lim.heavy.allow(`poll-compose:${guild.id}`)) throw new Error('Too many polls posted. Wait a minute and try again.');
      await ctx.publishDashboardPoll({ guild, channelId: channel.id, parsed, authorName: session.user.global_name ?? session.user.username });
      return ['events', `Poll published in #${channel.name}.`];
    },
    async 'voice/hub'({ guild, session }) {
      if (!ctx.ensureVoiceHub) throw new Error('Temporary voice is unavailable.');
      const P = PermissionFlags;
      if (guild.ownerId !== session.user.id) {
        const member = await guild.members.fetch(session.user.id, { force: true });
        if (!member?.permissions?.has?.(P.ManageChannels)) throw new Error('You need Manage Channels to create a voice hub.');
      }
      const bot = guild.members.me ?? await guild.members.fetchMe();
      if (!bot?.permissions?.has?.(P.ManageChannels) || !bot.permissions.has(P.MoveMembers)) throw new Error('The bot needs Manage Channels and Move Members.');
      const { channel, created } = await ctx.ensureVoiceHub(guild);
      return ['voice', created ? `Created the voice hub: ${channel.name}.` : `Voice hub already exists: ${channel.name}.`];
    },
    async 'rss/inspect'({ guild, form }) {
      const url = form.get('url')?.trim();
      if (!url || url.length > 2048) throw new Error('Enter an RSS or Atom feed URL.');
      if (!ctx.rss?.inspectFeed) throw new Error('Feed checking is unavailable.');
      if (!lim.heavy.allow(`rss:${guild.id}`)) throw new Error('Too many feed requests. Wait a minute and try again.');
      const { parsed } = await ctx.rss.inspectFeed(url);
      return {
        title: parsed.title?.slice(0, 250) ?? 'Untitled feed',
        latest: parsed.items[0]?.title?.slice(0, 250) ?? null,
      };
    },
    async 'tickets/panel'({ guild, session, form }) {
      if (!ctx.postTicketPanel || !ctx.settings.for(guild.id).tickets?.enabled) throw new Error('Enable tickets before posting a panel.');
      const P = PermissionFlags;
      const member = await guild.members.fetch(session.user.id, { force: true });
      if (!member || (guild.ownerId !== session.user.id && !member.permissions?.has?.(P.ManageRoles))) throw new Error('You need Manage Roles to choose ticket staff.');
      const channel = guild.channels?.get?.(form.get('channel'));
      if (channel?.type !== ChannelType.GuildText) throw new Error('Choose a text channel in this server.');
      const bot = guild.members.me ?? await guild.members.fetchMe();
      const canUseChannel = (id, roles, required, target = channel) => {
        const bits = channelPermissions({
          guildId: guild.id, everyonePerms: guild.roles?.get?.(guild.id)?.permissions,
          memberRoles: [...(roles?.cache?.values?.() ?? [])], memberId: id,
          overwrites: target.permissionOverwrites?.cache ?? new Map(), adminBit: P.Administrator,
        });
        return (bits & required) === required;
      };
      if (guild.ownerId !== session.user.id && !canUseChannel(member.id, member.roles, P.ViewChannel | P.SendMessages)) throw new Error('You need permission to view and post in the panel channel.');
      const botNeeds = P.ViewChannel | P.SendMessages | P.EmbedLinks | P.AddReactions | P.ReadMessageHistory;
      if (!bot || !canUseChannel(bot.id, bot.roles, botNeeds)) throw new Error('The bot needs permission to view the channel, read history, post embeds, and add reactions.');
      const roleIds = [...new Set(form.getAll('staffRole'))];
      if (!roleIds.length || roleIds.length > 20) throw new Error('Choose between 1 and 20 staff roles.');
      for (const id of roleIds) {
        const role = guild.roles.get(id);
        if (!role || id === guild.id || role.managed || (guild.ownerId !== session.user.id && role.position >= ctx.highestPosition(member))) throw new Error('Choose staff roles below your highest role.');
      }
      const logChannelId = form.get('logChannel') || null;
      if (logChannelId && !ctx.ticketLogAllowed?.(guild, logChannelId, roleIds)) throw new Error('Choose a private log channel limited to the selected staff roles and the bot.');
      if (logChannelId && !canUseChannel(bot.id, bot.roles, P.ViewChannel | P.SendMessages | P.EmbedLinks, guild.channels.get(logChannelId))) throw new Error('The bot needs permission to post embeds in the ticket log channel.');
      if (!lim.heavy.allow(`ticket-panel:${guild.id}`)) throw new Error('Too many ticket panels posted. Wait a minute and try again.');
      await ctx.postTicketPanel({ guild, channelId: channel.id, categoryEmojis: form.getAll('category'), roleIds, logChannelId });
      return ['tickets', `Ticket panel posted in #${channel.name}.`];
    },
    async reactionroles({ guild, session, form }) {
      if (!ctx.publishRoleMenu) throw new Error('Reaction roles are unavailable.');
      const P = PermissionFlags;
      const member = await guild.members.fetch(session.user.id, { force: true });
      if (!member || (guild.ownerId !== member.id && !member.permissions?.has?.(P.ManageRoles))) throw new Error('You need Manage Roles to publish a role menu.');
      const channel = guild.channels?.get?.(form.get('channel'));
      if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) throw new Error('Choose a text or announcement channel.');
      if (guild.ownerId !== member.id && !member.permissions?.has?.(P.Administrator)) {
        const bits = channelPermissions({
          guildId: guild.id, everyonePerms: guild.roles.get(guild.id)?.permissions,
          memberRoles: [...(member.roles?.cache?.values?.() ?? [])], memberId: member.id,
          overwrites: channel.permissionOverwrites?.cache ?? new Map(), adminBit: P.Administrator,
        });
        const required = P.ViewChannel | P.SendMessages;
        if ((bits & required) !== required) throw new Error('You need permission to view and post in that channel.');
      }
      const mode = form.get('mode');
      const messageId = mode === 'existing' ? form.get('message')?.trim() : null;
      if (mode !== 'new' && !/^\d+$/.test(messageId ?? '')) throw new Error('Enter an existing message ID.');
      const title = form.get('title')?.trim();
      if (!title || title.length > 100) throw new Error('Enter a menu title up to 100 characters.');
      const emojis = form.getAll('emoji').map((value) => value.trim());
      const roles = form.getAll('role');
      if (emojis.length !== roles.length || emojis.some((emoji, index) => Boolean(emoji) !== Boolean(roles[index]))) throw new Error('Choose an emoji and a role for each pair.');
      const pairs = emojis.flatMap((emoji, index) => emoji ? [{ emoji, roleId: roles[index] }] : []);
      if (!lim.heavy.allow(`role-menu:${guild.id}`)) throw new Error('Too many role menu requests. Try again in a minute.');
      const menu = await ctx.publishRoleMenu({ guild, moderator: member, channelId: channel.id, messageId, title, unique: form.get('unique') === '1', pairs });
      return ['reactionroles', `Role menu #${menu.number} ${messageId ? 'attached' : 'posted'} in #${channel.name}.`];
    },
    async 'settings/test-channel'({ guild, session, form, url }) {
      const channel = guild.channels?.get?.(form.get('channel'));
      if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
        throw new Error('Choose a text or announcement channel in this server.');
      }
      const P = PermissionFlags;
      if (guild.ownerId !== session.user.id) {
        const member = await guild.members.fetch(session.user.id, { force: true });
        if (!member?.permissions?.has?.(P.Administrator)) {
          const bits = channelPermissions({
            guildId: guild.id, everyonePerms: guild.roles?.get?.(guild.id)?.permissions,
            memberRoles: [...(member?.roles?.cache?.values?.() ?? [])], memberId: session.user.id,
            overwrites: channel.permissionOverwrites?.cache ?? new Map(), adminBit: P.Administrator,
          });
          const required = P.ViewChannel | P.SendMessages;
          if ((bits & required) !== required) throw new Error('You need permission to view and post in that channel.');
        }
      }
      if (!lim.heavy.allow(`channel-test:${guild.id}`)) throw new Error('Too many channel tests. Try again in a minute.');
      const kind = form.get('kind');
      let message = 'Outpost Head Bot dashboard test. The bot can post in this channel.';
      if (kind) {
        if (!['welcome', 'goodbye'].includes(kind)) throw new Error('Choose a welcome or goodbye message.');
        const template = form.get('message')?.trim();
        if (!template || template.length > 1000) throw new Error('The test message needs 1–1,000 characters.');
        const rulesChannel = kind === 'welcome' && guild.channels?.get?.(form.get('rules'));
        const sample = formatWelcome(template, {
          userId: session.user.id, username: 'Sample member', server: guild.name, count: guild.memberCount, rulesChannelId: rulesChannel?.id,
        }).replaceAll(`<@${session.user.id}>`, '@Sample member');
        message = `Outpost Head Bot · ${kind} test\n${sample}`;
        if (message.length > 2000) throw new Error('The rendered test message is too long.');
      }
      try {
        await ctx.client.channels.send(channel.id, kind ? { content: message, allowedMentions: { parse: [], users: [], roles: [], repliedUser: false } } : message);
      } catch {
        throw new Error('The bot could not send a test message. Check that it can view and post in this channel, then try again.');
      }
      const backTab = url.searchParams.get('back');
      return [['welcome', 'logs'].includes(backTab) ? backTab : 'settings', `Test message sent to #${channel.name}.`];
    },
    async 'settings/batch'({ guild, session, form, url }) {
      let entries;
      try { entries = JSON.parse(form.get('edits')); } catch { throw new Error('Invalid settings batch.'); }
      if (!Array.isArray(entries) || !entries.length || entries.length > Object.keys(SETTABLE).length) throw new Error('Invalid settings batch.');
      const current = ctx.settings.for(guild.id);
      const overrides = ctx.settings.overrides(guild.id);
      const paths = new Set();
      const edits = entries.map((entry) => {
        if (!entry || typeof entry.key !== 'string' || !Object.hasOwn(SETTABLE, entry.key)
          || !Array.isArray(entry.values) || !entry.values.every((value) => typeof value === 'string')
          || typeof entry.revision !== 'string') throw new Error('Invalid setting in batch.');
        const { key, revision, values } = entry;
        const { path } = SETTABLE[key];
        if (paths.has(path)) throw new Error(`Duplicate setting: ${key}.`);
        paths.add(path);
        if (!safeEqual(revision, settingRevision(guild.id, key, getPath(current, path), Object.hasOwn(overrides, path)))) {
          throw Object.assign(new Error(`Conflict: ${key} changed since this page loaded. Reload before retrying.`), { settingKey: key });
        }
        const row = new URLSearchParams({ key });
        values.forEach((value) => row.append('value', value));
        try { return parseDashboardSetting(guild, row); }
        catch (error) { throw Object.assign(new Error(`${key}: ${error.message}`, { cause: error }), { settingKey: key }); }
      });
      ctx.settings.applyBatch(guild.id, edits, { by: session.user.id, source: 'dashboard', batchId: randomId() });
      return [url.searchParams.get('back') === 'welcome' ? 'welcome' : 'settings', `Saved ${edits.length} settings.`];
    },
    async settings({ guild, session, form, url }) {
      const op = form.get('op');
      const backTab = ['freegames', 'ai', 'digest', 'welcome', 'moderation', 'tickets', 'voice', 'levels', 'logs', 'verification'].includes(url.searchParams.get('back')) ? url.searchParams.get('back') : 'settings';
      if (op === 'create-channel' || op === 'link-channel') return [backTab, await createSettingsChannel(guild, session, form.get('key'), op === 'link-channel')];
      const { path, value, reset, message } = parseDashboardSetting(guild, form);
      const meta = { by: session.user.id, source: 'dashboard' };
      if (reset) ctx.settings.reset(guild.id, path, meta);
      else ctx.settings.set(guild.id, path, value, meta);
      return [backTab, `Saved: ${message}`];
    },
    async 'freegames/stores' ({ guild, session, form }) {
      const picked = form.getAll('store').filter((s) => s === 'all' || Object.hasOwn(STORES, s));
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
      if (!isPostableChannel(channel)) throw new Error('pick a text channel');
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
      const channel = guild.channels.get?.(form.get('channel'));
      if (!isPostableChannel(channel)) throw new Error('pick a text channel');
      if (!lim.heavy.allow(`panel:${guild.id}`)) throw new Error('slow down: try again in a minute');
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
    if (FONTS.has(path)) {
      res.writeHead(200, { 'content-type': 'font/ttf', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' });
      return res.end(FONTS.get(path));
    }
    if (path === '/static/settings.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }); return res.end(SETTINGS_JS); }
    if (path === '/static/overview.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }); return res.end(OVERVIEW_JS); }
    if (path === '/static/entity-picker.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }); return res.end(ENTITY_PICKER_JS); }
    if (path === '/static/ticket-wizard.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }); return res.end(TICKET_WIZARD_JS); }
    if (path === '/static/commands.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }); return res.end(COMMANDS_JS); }
    if (path === '/static/rss.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }); return res.end(RSS_JS); }
    if (path === '/static/role-menus.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }); return res.end(ROLE_MENU_JS); }
    if (path === '/static/favicon.svg') { res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' }); return res.end(FAVICON); }
    if (path === '/login' && req.method === 'GET') return login(req, res);
    if (path === '/auth/callback' && req.method === 'GET') return callback(req, res, url);

    const session = sessionOf(req);
    if (req.method === 'POST') {
      if (!sameSite(req)) return errorPage(res, 403, 'Cross-site request blocked.');
      if (!session) return redirect(res, '/');
      if (!lim.post.allow(session.user.id)) return errorPage(res, 429, 'Too many changes in a minute. Wait a moment.', session);
      const form = await readForm(req, /^\/g\/\d+\/settings\/batch$/.test(path) ? 128 * 1024 : undefined);
      if (!safeEqual(form.get('csrf'), session.csrf)) return errorPage(res, 403, 'Your form expired. Reload the page and try again.', session);
      if (path === '/logout') {
        sessions.destroy(session.id);
        oauth.revoke?.(session.token);
        return redirect(res, '/', { 'set-cookie': cookie('hb_sid', '', { maxAge: 0, secure: secureCookies }) });
      }
      const m = /^\/g\/(\d+)\/([a-z/-]+)$/.exec(path);
      const guild = m && guildById(m[1]);
      if (!m || !Object.hasOwn(actions, m[2])) return errorPage(res, 404, 'No such action.', session);
      if (!guild || !(await canManage(session, guild, { fresh: ['settings/batch', 'settings/test-channel', 'reactionroles', 'tickets/panel', 'voice/hub', 'events/poll', 'verification/panel'].includes(m[2]) }))) return errorPage(res, 403, 'You need Manage Server in that server.', session);
      if (m[2] === 'rss/inspect') {
        const json = { 'content-type': 'application/json; charset=utf-8' };
        try {
          const result = await ctx.withGuild(guild, () => actions[m[2]]({ guild, form }));
          return send(res, 200, JSON.stringify(result), json);
        } catch (error) {
          return send(res, 400, JSON.stringify({ error: error.message.slice(0, 300) }), json);
        }
      }
      try {
        const [tab, msg] = await ctx.withGuild(guild, () => actions[m[2]]({ guild, session, form, url }));
        return back(res, `/g/${guild.id}/${tab === '' ? '' : tab}`, msg);
      } catch (err) {
        const tab = m[2].startsWith('settings') ? (['freegames', 'ai', 'digest', 'welcome', 'moderation', 'tickets', 'voice', 'levels', 'logs', 'verification'].includes(url.searchParams.get('back')) ? url.searchParams.get('back') : 'settings') : m[2].split('/')[0];
        const field = m[2] === 'settings/batch' && err.settingKey ? `?field=${encodeURIComponent(err.settingKey)}` : '';
        return back(res, `/g/${guild.id}/${tab}${field}`, err.message, true);
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return errorPage(res, 405, 'Method not allowed.');
    if (!session) return path === '/' ? page(res, { title: 'Sign in', body: landing({ configured: oauth.configured }) }) : redirect(res, '/');
    if (path === '/') return home(req, res, session, url);
    const m = /^\/g\/(\d+)\/([a-z]*)$/.exec(path);
    if (!m || !Object.hasOwn(tabs, m[2])) return errorPage(res, 404, 'That page does not exist.', session);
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
