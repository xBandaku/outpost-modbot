// Per-server settings. config.json holds the defaults; each server can override any of them with !set.
// Features keep reading `config.something`: `config` is a proxy that answers with the settings of the
// server the current event belongs to (tracked with AsyncLocalStorage), or the defaults outside events.
import { AsyncLocalStorage } from 'node:async_hooks';
import { JsonFile } from './jsonfile.js';

const als = new AsyncLocalStorage();

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = isObj(o[k]) ? o[k] : (o[k] = {});
  o[keys.at(-1)] = value;
}
export function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/** Which server does this event belong to? Looks through the event's arguments. */
export function guildIdOf(args) {
  for (const a of args) {
    if (!a || typeof a !== 'object') continue;
    const id = a.guildId ?? a.guild?.id ?? a.reaction?.guildId ?? a.message?.guildId;
    if (typeof id === 'string' && id) return id;
  }
  return null;
}

export class Settings {
  /** defaults: the parsed config.json object. path: where server overrides are saved. */
  constructor(defaults, path) {
    this.defaults = defaults;
    this.file = new JsonFile(path, {}); // guildId -> { "dotted.path": value }
    this.cache = new Map();
  }

  /** Full settings for a server: defaults with that server's overrides applied. */
  for(guildId) {
    if (!guildId) return this.defaults;
    if (!this.cache.has(guildId)) {
      const merged = structuredClone(this.defaults);
      for (const [path, value] of Object.entries(this.file.data[guildId] ?? {})) setPath(merged, path, value);
      this.cache.set(guildId, merged);
    }
    return this.cache.get(guildId);
  }

  overrides(guildId) { return { ...(this.file.data[guildId] ?? {}) }; }

  applyBatch(guildId, edits, meta) {
    const previous = this.file.data[guildId];
    const next = { ...previous };
    const before = this.for(guildId);
    for (const { path, value, reset } of edits) {
      if (reset) delete next[path];
      else next[path] = value;
    }
    this.file.data[guildId] = next;
    try {
      this.file.save();
    } catch (error) {
      if (previous === undefined) delete this.file.data[guildId];
      else this.file.data[guildId] = previous;
      throw error;
    }
    this.cache.delete(guildId);
    const after = this.for(guildId);
    for (const { path, reset } of edits) {
      this.#changed({ guildId, path, old: getPath(before, path), value: getPath(after, path), reset, ...meta });
    }
  }

  /** meta: { by: userId, source: '!set' | '!autosetup' | 'dashboard' | ... } for the audit log. */
  set(guildId, path, value, meta = {}) {
    const old = getPath(this.for(guildId), path);
    (this.file.data[guildId] ??= {})[path] = value;
    this.file.save();
    this.cache.delete(guildId);
    this.#changed({ guildId, path, old, value, reset: false, ...meta });
  }

  reset(guildId, path, meta = {}) {
    const old = getPath(this.for(guildId), path);
    if (this.file.data[guildId]) delete this.file.data[guildId][path];
    this.file.save();
    this.cache.delete(guildId);
    this.#changed({ guildId, path, old, value: getPath(this.for(guildId), path), reset: true, ...meta });
  }

  /** Listeners get every change (the settings audit log uses this). */
  onChange(fn) { (this.listeners ??= []).push(fn); }
  #changed(change) {
    if (JSON.stringify(change.old) === JSON.stringify(change.value) && !change.reset) return;
    for (const fn of this.listeners ?? []) {
      try { fn(change); } catch (err) { console.warn(`[settings] listener: ${err.message}`); }
    }
  }

  /** Swap in new defaults (after !reload). */
  replaceDefaults(next) {
    this.defaults = next;
    this.cache.clear();
  }

  /** Runs fn with `guildId` as the current server, so config reads inside it use that server's settings. */
  run(guildId, fn) { return als.run({ guildId }, fn); }
  currentGuildId() { return als.getStore()?.guildId ?? null; }

  /** The object features use as `config`. */
  proxy() {
    const self = this;
    return new Proxy({}, {
      get: (_t, key) => self.for(self.currentGuildId())[key],
      set: (_t, key, value) => { self.defaults[key] = value; self.cache.clear(); return true; },
      has: (_t, key) => key in self.for(self.currentGuildId()),
      ownKeys: () => Reflect.ownKeys(self.for(self.currentGuildId())),
      getOwnPropertyDescriptor: (_t, key) => {
        const v = self.for(self.currentGuildId());
        return key in v ? { value: v[key], enumerable: true, configurable: true, writable: true } : undefined;
      },
    });
  }
}

// ---------- what !set can change ----------
// type: channel | role | roles | bool | number | text
export const SETTABLE = {
  prefix: { path: 'prefix', type: 'text', about: 'command prefix' },
  modlog: { path: 'channels.modLog', type: 'channel', about: 'cases, joins/leaves, server changes' },
  automodlog: { path: 'channels.automodLog', type: 'channel', about: 'automod, reports, alerts' },
  messagelog: { path: 'logging.messageChannel', type: 'channel', about: 'edited and deleted messages' },
  modmail: { path: 'modmail.channel', type: 'channel', about: 'modmail threads, appeals, transcripts' },
  welcome: { path: 'welcome.channel', type: 'channel', about: 'welcome messages' },
  welcomemessage: { path: 'welcome.message', type: 'text', about: 'welcome text ({user} {server} {count} {rules})' },
  goodbye: { path: 'goodbye.channel', type: 'channel', about: 'goodbye messages' },
  goodbyemessage: { path: 'goodbye.message', type: 'text', about: 'goodbye text ({username} {server} {count})' },
  rules: { path: 'welcome.rulesChannel', type: 'channel', about: 'channel {rules} links to' },
  starboard: { path: 'starboard.channel', type: 'channel', about: 'starboard' },
  polls: { path: 'polls.channel', type: 'channel', about: 'where !poll posts' },
  verifychannel: { path: 'verification.channel', type: 'channel', about: 'verification panel channel' },
  memberrole: { path: 'roles.member', type: 'role', about: 'given on join / after verifying' },
  mutedrole: { path: 'roles.muted', type: 'role', about: 'used by !mute' },
  modrole: { path: 'modmail.pingRole', type: 'role', about: 'pinged for modmail and tickets' },
  staffroles: { path: 'roles.staff', type: 'roles', about: 'added to tickets; can talk during !lockdown' },
  exemptroles: { path: 'roles.exempt', type: 'roles', about: 'never touched by automod' },
  verification: { path: 'verification.enabled', type: 'bool', about: 'react-to-verify gate' },
  autorole: { path: 'autoRole', type: 'bool', about: 'give the member role on join' },
  automod: { path: 'automod.enabled', type: 'bool', about: 'automod on/off' },
  invites: { path: 'automod.blockInvites', type: 'bool', about: 'delete invite links to other servers' },
  maxmentions: { path: 'automod.maxMentions', type: 'number', about: 'most mentions per message' },
  welcomeon: { path: 'welcome.enabled', type: 'bool', about: 'post welcome messages' },
  goodbyeon: { path: 'goodbye.enabled', type: 'bool', about: 'post goodbye messages' },
  tickets: { path: 'tickets.enabled', type: 'bool', about: 'ticket panel' },
  modmailon: { path: 'modmail.enabled', type: 'bool', about: 'modmail by DM' },
  leveling: { path: 'leveling.enabled', type: 'bool', about: 'XP and levels' },
  levelannounce: { path: 'leveling.announceChannel', type: 'channel', about: 'level-up announcements (defaults to the message channel)' },
  levelignore: { path: 'leveling.ignoreChannels', type: 'channels', about: 'channels where messages do not earn XP' },
  starboardon: { path: 'starboard.enabled', type: 'bool', about: 'starboard' },
  linkscan: { path: 'automod.linkScan.enabled', type: 'bool', about: 'scam link scanning' },
  raid: { path: 'raid.enabled', type: 'bool', about: 'raid alerts and raid mode' },
  raidchannels: { path: 'raid.slowmodeChannels', type: 'channels', about: 'channels raid mode slows down' },
  antinuke: { path: 'antinuke.enabled', type: 'bool', about: 'stop mass channel/role deletes and bans' },
  altdetection: { path: 'altDetection.enabled', type: 'bool', about: 'flag joins named like banned users' },
  honeypot: { path: 'honeypot.enabled', type: 'bool', about: 'trap channel for spam bots' },
  honeypotchannel: { path: 'honeypot.channel', type: 'channel', about: 'the trap channel' },
  honeypotaction: { path: 'honeypot.action', type: 'choice', choices: ['ban', 'kick', 'timeout'], about: 'what happens to anyone who posts there' },
  appeals: { path: 'appeals.enabled', type: 'bool', about: 'ban appeals by DM' },
  newaccountdays: { path: 'newAccountDays', type: 'number', about: 'flag accounts younger than this' },
  antieveryone: { path: 'automod.antiEveryone', type: 'bool', about: 'delete @everyone / @here attempts' },
  maxlines: { path: 'automod.maxLines', type: 'number', about: 'most lines per message (0 = no limit)' },
  dehoist: { path: 'automod.dehoist', type: 'bool', about: 'rename names starting with ! etc. (needs Manage nicknames)' },
  freegames: { path: 'freeGames.channel', type: 'channel', about: 'where free game alerts go' },
  freegameson: { path: 'freeGames.enabled', type: 'bool', about: 'free game alerts (Epic, Steam, GOG...)' },
  freegamesping: { path: 'freeGames.pingRole', type: 'role', about: 'role pinged for each free game' },
  digest: { path: 'digest.enabled', type: 'bool', about: 'weekly digest of free games and feed posts' },
  digestchannel: { path: 'digest.channel', type: 'channel', about: 'where the weekly digest goes (default: free games channel)' },
  lfgchannel: { path: 'lfg.channel', type: 'channel', about: 'forum or channel for !lfg posts' },
  lfg: { path: 'lfg.enabled', type: 'bool', about: '!lfg looking-for-group posts' },
  freegamesupcoming: { path: 'freeGames.previewUpcoming', type: 'bool', about: 'preview upcoming Epic freebies before they start' },
  statuschannel: { path: 'serverStatus.channel', type: 'channel', about: 'where the game server status panel goes' },
  logapps: { path: 'logging.routes.applications', type: 'channel', about: 'log: bots added' },
  logchannels: { path: 'logging.routes.channels', type: 'channel', about: 'log: channels created/edited/deleted, permissions, pins (and threads/webhooks if those have none)' },
  logthreads: { path: 'logging.routes.threads', type: 'channel', about: 'log: threads created/edited/deleted' },
  logwebhooks: { path: 'logging.routes.webhooks', type: 'channel', about: 'log: webhooks' },
  logemojis: { path: 'logging.routes.emojis', type: 'channel', about: 'log: emojis and stickers' },
  loginvites: { path: 'logging.routes.invites', type: 'channel', about: 'log: invites created/deleted' },
  logmessages: { path: 'logging.routes.messages', type: 'channel', about: 'log: message edits and deletes' },
  logmembers: { path: 'logging.routes.members', type: 'channel', about: 'log: joins, leaves, nickname and role changes' },
  logroles: { path: 'logging.routes.roles', type: 'channel', about: 'log: roles created/edited/deleted' },
  logserver: { path: 'logging.routes.server', type: 'channel', about: 'log: server settings (and roles/members if those have none)' },
  logmoderation: { path: 'logging.routes.moderation', type: 'channel', about: 'log: kicks, bans and unbans done outside the bot' },
  logbot: { path: 'logging.routes.bot', type: 'channel', about: 'log: bot updates, GitHub status, crashes and setup notices' },
  logvoice: { path: 'logging.routes.voice', type: 'channel', about: 'log: voice joins, leaves, moves and disconnects' },
  logignore: { path: 'logging.ignoreChannels', type: 'channels', about: 'exclude these channels from event logging' },
  suggestions: { path: 'suggestions.enabled', type: 'bool', about: '!suggest suggestions with voting' },
  suggestionschannel: { path: 'suggestions.channel', type: 'channel', about: 'where !suggest posts' },
  birthdays: { path: 'birthdays.enabled', type: 'bool', about: 'birthday shout-outs (!birthday)' },
  birthdaychannel: { path: 'birthdays.channel', type: 'channel', about: 'where birthday shout-outs go (default: #general or #hangout)' },
  birthdayrole: { path: 'birthdays.role', type: 'role', about: 'role given for 24 hours on someone\'s birthday' },
  counting: { path: 'counting.enabled', type: 'bool', about: 'counting game in #counting' },
  countingchannel: { path: 'counting.channel', type: 'channel', about: 'the counting channel' },
  staffreport: { path: 'summary.enabled', type: 'bool', about: 'weekly staff report (Mondays 9:00)' },
  staffreportchannel: { path: 'summary.channel', type: 'channel', about: 'where the weekly staff report goes (default: mod log)' },
  appealreminder: { path: 'appeals.remindAfterHours', type: 'number', about: 'ping staff about appeals unanswered this long (0 = off)' },
  tempvoice: { path: 'tempVoice.enabled', type: 'bool', about: 'temporary voice rooms from the "➕ Create a room" channel' },
  warnexpiry: { path: 'warnings.expireDays', type: 'number', about: 'days before a warning stops counting toward punishments (0 = never)' },
  autodelete: { path: 'autoDelete.commandReplySeconds', type: 'number', about: 'seconds before bot command replies are deleted (0 = keep them)' },
  autodeletecommand: { path: 'autoDelete.deleteCommand', type: 'bool', about: 'also delete the !command message with its reply' },
  helptimeout: { path: 'help.timeoutSeconds', type: 'number', about: 'seconds without a page turn before !help deletes itself (0 = keep it)' },
  slashcommands: { path: 'slashCommands', type: 'bool', about: 'also accept /command (except the app\'s own /kick /ban /nick /me)' },
};

/**
 * Splits a typed list of channels or roles into items without breaking names that contain spaces
 * ("Hang Out", "Twitch Ping"). Mentions and IDs are always separate items; commas separate names;
 * otherwise words are joined back together whenever they form an existing name.
 */
export function listParts(text, collection, sigil) {
  const items = [];
  const known = (name) => !!collection?.find?.((x) => x.name?.toLowerCase() === name.replace(new RegExp(`^\\${sigil}`), '').toLowerCase());
  const rest = text.replace(/<[#@]&?\d+>|\b\d{15,}\b/g, (m) => { items.push(m); return ','; });
  for (const chunk of rest.split(',').map((c) => c.trim()).filter(Boolean)) {
    if (known(chunk)) { items.push(chunk); continue; }
    // No commas: take the longest run of words that is a real name, then continue after it.
    const words = chunk.split(/\s+/);
    for (let i = 0; i < words.length;) {
      let j = words.length;
      while (j > i + 1 && !known(words.slice(i, j).join(' '))) j--;
      items.push(words.slice(i, j).join(' '));
      i = j;
    }
  }
  return items;
}

/**
 * Turns what someone typed into a value to store. Channels and roles are stored by name (features find
 * them by name), so a mention is turned into that channel's or role's current name.
 * Returns { value } or { error }.
 */
export function parseSetting(def, raw, guild) {
  const text = (raw ?? '').trim();
  if (!text) return { error: 'Give a value.' };
  switch (def.type) {
    case 'bool': {
      if (/^(on|true|yes|enable|enabled|1)$/i.test(text)) return { value: true };
      if (/^(off|false|no|disable|disabled|0)$/i.test(text)) return { value: false };
      return { error: 'Use `on` or `off`.' };
    }
    case 'number': {
      const n = Number(text);
      return Number.isFinite(n) && n >= 0 ? { value: n } : { error: 'Give a number.' };
    }
    case 'channel': {
      const id = /^<#(\d+)>$/.exec(text)?.[1] ?? (/^\d{5,}$/.test(text) ? text : null);
      // By name, only channels that hold messages: "General" must not pick the voice channel of that name.
      const ch = id ? guild.channels.get(id) : guild.channels.find((c) => c.name?.toLowerCase() === text.replace(/^#/, '').toLowerCase() && ![2, 4, 13].includes(c.type));
      // Store the ID, not the name: a rename or a same-named channel can't send posts to the wrong place.
      return ch ? { value: ch.id } : { error: `No channel ${text}.` };
    }
    case 'choice': {
      const pick = def.choices.find((c) => c === text.toLowerCase());
      return pick ? { value: pick } : { error: `Use one of: ${def.choices.join(', ')}.` };
    }
    case 'channels': {
      const names = [];
      for (const part of listParts(text, guild.channels, '#')) {
        const r = parseSetting({ type: 'channel' }, part, guild);
        if (r.error) return r;
        names.push(r.value);
      }
      return { value: names };
    }
    case 'role':
    case 'roles': {
      const parts = def.type === 'roles' ? listParts(text, guild.roles, '@') : [text];
      const names = [];
      for (const part of parts) {
        const id = /^<@&(\d+)>$/.exec(part)?.[1] ?? (/^\d{5,}$/.test(part) ? part : null);
        const role = id ? guild.roles.get(id) : guild.roles.find((r) => r.name.toLowerCase() === part.replace(/^@/, '').toLowerCase());
        if (!role) return { error: `No role ${part}.` };
        names.push(role.name);
      }
      return { value: def.type === 'roles' ? names : names[0] };
    }
    default:
      return { value: text.slice(0, 1000) };
  }
}
