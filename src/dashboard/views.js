// Page templates for the dashboard. Everything user-provided goes through html`` (auto-escaped).
import { html, raw, esc } from './html.js';

export const initials = (name) => String(name ?? '?').replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

/** Discord-style markdown (bold, links, timestamps, line breaks) → safe HTML. */
export function md(text, names = {}) {
  let s = esc(text ?? '');
  const nm = (k, id) => { const n = k === '#' ? names.channel?.(id) : k === '@' ? names.user?.(id) : names.role?.(id); return n ? esc(`${k === '#' ? '#' : '@'}${n}`) : null; };
  s = s.replace(/&lt;t:(\d+)(?::[a-zA-Z])?&gt;/g, (_, t) => new Date(Number(t) * 1000).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/New_York' }));
  s = s.replace(/&lt;(#|@&amp;|@)(\d+)&gt;/g, (_, k, id) => `<span class="mono muted">${nm(k === '@&amp;' ? '&' : k, id) ?? `${k === '#' ? '#' : '@'}${id.slice(-6)}`}</span>`);
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, t, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/~~([^~]+)~~/g, '<s>$1</s>').replace(/`([^`]+)`/g, '<code>$1</code>');
  return raw(s.replace(/\n/g, '<br>'));
}

export const when = (t) => (t ? new Date(t).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/New_York' }) : '—');

export function layout({ title, session, body, guild = null, tab = null, flash = null, version = '' }) {
  const tabs = [['', '◈ Overview'], ['settings', '⚙ Settings'], ['freegames', '🎮 Free games'], ['rss', '📰 RSS feeds'], ['status', '📡 Server status'], ['ai', '🤖 AI chat'], ['digest', '🗞 Digest'], ['cases', '⚖ Cases'], ['logs', '📜 Logs'], ['audit', '🛡 Settings audit']];
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Outpost Head Bot</title><link rel="stylesheet" href="/static/app.css"><link rel="icon" href="/static/favicon.svg"></head>
<body><div class="wrap">
<header class="top"><a class="brand" href="/"><span class="logo">◆</span><span>Head Bot<small>Outpost control deck</small></span></a><span class="spacer"></span>
${session ? html`<span class="who"><span class="avatar">${initials(session.user.global_name ?? session.user.username)}</span>${session.user.global_name ?? session.user.username}</span>
<form method="post" action="/logout" class="inline"><input type="hidden" name="csrf" value="${session.csrf}"><button class="btn small mag">Sign out</button></form>` : ''}
</header>
${flash ? html`<div class="flash ${flash.err ? 'err' : ''}">${flash.err ? '✖ ' : '✔ '}${flash.text}</div>` : ''}
${guild ? html`<div class="layout"><nav class="side"><div class="gname">${guild.name}</div>${tabs.map(([k, label]) => html`<a class="${tab === k ? 'on' : ''}" href="/g/${guild.id}/${k}">${label}</a>`)}<a href="/">← All servers</a></nav><main>${body}</main></div>` : body}
<div class="footer">Outpost Head Bot ${version} · signed in with Outpost OAuth2 · changes apply instantly</div>
</div></body></html>`;
}

export function settingRow({ key, def, value, custom, csrf, action, options = {} }) {
  const isChan = (c, v) => c.id === String(v) || c.name.toLowerCase() === String(v).toLowerCase(); // a stored channel is an ID (older ones a name)
  const missing = value && ((def.type === 'channel' && !(options.channels ?? []).some((c) => isChan(c, value))) || (def.type === 'role' && !(options.roles ?? []).some((r) => r.name.toLowerCase() === String(value).toLowerCase())));
  const control = (() => {
    switch (def.type) {
      case 'bool': return html`<label class="switch"><input type="hidden" name="value" value="off"><input type="checkbox" name="value" value="on" ${value ? 'checked' : ''}>${value ? 'ON' : 'OFF'}</label>`;
      case 'channel': return html`<select name="value"><option value="">(not set)</option>${(options.channels ?? []).map((c) => html`<option value="${c.id}" ${value && isChan(c, value) ? 'selected' : ''}>#${c.name}</option>`)}${value && !(options.channels ?? []).some((c) => isChan(c, value)) ? html`<option value="" selected>#${value} (missing)</option>` : ''}</select>`;
      case 'channels': return html`<select name="value" multiple>${(options.channels ?? []).map((c) => html`<option value="${c.id}" ${(value ?? []).some((v) => String(v).toLowerCase() === c.name.toLowerCase() || v === c.id) ? 'selected' : ''}>#${c.name}</option>`)}</select>`;
      case 'role': return html`<select name="value"><option value="">(not set)</option>${(options.roles ?? []).map((r) => html`<option value="${r.id}" ${String(value ?? '').toLowerCase() === r.name.toLowerCase() ? 'selected' : ''}>@${r.name}</option>`)}${value && !(options.roles ?? []).some((r) => r.name.toLowerCase() === String(value).toLowerCase()) ? html`<option value="" selected>@${value} (missing)</option>` : ''}</select>`;
      case 'roles': return html`<select name="value" multiple>${(options.roles ?? []).map((r) => html`<option value="${r.id}" ${(value ?? []).some((v) => String(v).toLowerCase() === r.name.toLowerCase()) ? 'selected' : ''}>@${r.name}</option>`)}</select>`;
      case 'choice': return html`<select name="value">${def.choices.map((c) => html`<option ${c === value ? 'selected' : ''}>${c}</option>`)}</select>`;
      case 'number': return html`<input type="number" name="value" min="0" step="any" value="${value ?? ''}">`;
      default: return html`<input type="text" name="value" maxlength="1000" value="${value ?? ''}">`;
    }
  })();
  return html`<form method="post" action="${action}" class="row"><input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="key" value="${key}">
<div class="k">${key} ${custom ? html`<span class="tag mag">custom</span>` : ''}${missing ? html` <span class="tag warn" title="no channel or role with that name in this server">missing</span>` : ''}<small>${def.about}</small></div><div>${control}</div>
<div class="actions"><button class="btn small" name="op" value="save">Save</button>${custom ? html`<button class="btn small danger" name="op" value="reset" title="back to the default">Reset</button>` : ''}</div></form>`;
}

export function landing({ configured, error }) {
  return html`<section class="hero"><div><div class="ring">◆</div>
<h1>Outpost <span class="glow">Head Bot</span><br>control deck</h1>
<p>Manage the bot's settings, free game alerts, feeds, game server panel, cases and logs for every server where you have <b>Manage Server</b>.</p>
${configured ? html`<a class="btn big" href="/login">⟶ Sign in with Outpost</a>` : html`<div class="flash err">Sign-in isn't set up yet: the bot owner needs to add DASHBOARD_CLIENT_SECRET to the bot's .env and register the redirect URI.</div>`}
${error ? html`<div class="flash err mt20">${error}</div>` : ''}</div></section>`;
}
