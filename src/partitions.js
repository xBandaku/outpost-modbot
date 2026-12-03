// Per-server storage: which parts of each data file belong to which server.
//
// Features keep one `store.data` object in memory, exactly as before. When a file listed here is saved,
// JsonFile splits it: each server's entries go to data/servers/<serverId>/<file>.json, and whatever
// isn't tied to a server (counters, the next case number, panel lists...) stays in data/<file>.json.
// Loading merges them back. An old single file is split on its first save (a copy is kept first).
//
// Rule kinds, at a dotted `path` inside the file ('' = the whole file):
//   key     an object whose keys are server IDs                  { "<serverId>": ... }
//   prefix  an object whose keys start with "<serverId>:"        { "<serverId>:<userId>": ... }
//   field   an object or array whose entries have a .guildId    [{ guildId, ... }] / { id: { guildId } }
export const PARTITIONS = {
  'settings.json': [{ path: '', kind: 'key' }],
  'cases.json': [{ path: 'cases', kind: 'field' }],
  'warnings.json': [{ path: '', kind: 'prefix' }],
  'mutes.json': [{ path: '', kind: 'prefix' }],
  'tempbans.json': [{ path: '', kind: 'prefix' }],
  'evasion.json': [{ path: '', kind: 'prefix' }],
  'levels.json': [{ path: '', kind: 'key' }],
  'appeals.json': [{ path: 'open', kind: 'field' }, { path: 'denied', kind: 'prefix' }],
  'polls.json': [{ path: 'polls', kind: 'field' }],
  'reminders.json': [{ path: 'reminders', kind: 'field' }],
  'schedules.json': [{ path: 'items', kind: 'field' }],
  'settings-audit.json': [{ path: 'entries', kind: 'field' }],
  'support.json': [{ path: 'threads', kind: 'field' }, { path: 'ticketPanels', kind: 'field' }],
  'logactions.json': [{ path: 'cards', kind: 'field' }],
  'logbook.json': [{ path: 'guilds', kind: 'key' }],
  'guard.json': [{ path: 'banned', kind: 'field' }],
  'rss.json': [{ path: 'feeds', kind: 'field' }, { path: 'history', kind: 'field' }],
  'freegames.json': [{ path: 'posted', kind: 'key' }, { path: 'history', kind: 'field' }, { path: 'rolePanels', kind: 'field' }],
  'serverstatus.json': [{ path: 'guilds', kind: 'key' }],
  'digest.json': [{ path: 'lastSent', kind: 'key' }],
  'setupgaps.json': [{ path: '', kind: 'key' }],
  'community.json': [
    { path: 'birthdays', kind: 'key' }, { path: 'announced', kind: 'key' }, { path: 'counting', kind: 'key' },
    { path: 'stars', kind: 'key' }, { path: 'roles', kind: 'field' }, { path: 'sticky', kind: 'key' },
  ],
  'suggestions.json': [{ path: 'next', kind: 'key' }, { path: 'items', kind: 'prefix' }],
  'tags.json': [{ path: 'guilds', kind: 'key' }],
  'temproles.json': [{ path: 'items', kind: 'field' }],
  'rolemenus.json': [{ path: 'next', kind: 'key' }, { path: 'menus', kind: 'prefix' }],
  'lockdowns.json': [{ path: '', kind: 'field' }],
  'voice.json': [{ path: 'rooms', kind: 'key' }, { path: 'statChannels', kind: 'key' }],
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const get = (obj, path) => (path ? path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj) : obj);
function set(obj, path, value) {
  if (!path) return value;
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = isObj(o[k]) ? o[k] : (o[k] = {});
  o[keys.at(-1)] = value;
  return obj;
}
const ID = /^\d{5,}$/;

/** The server an entry belongs to, or null if it isn't tied to one. */
function ownerOf(kind, key, value) {
  if (kind === 'key') return ID.test(key) ? key : null;
  if (kind === 'prefix') { const g = String(key).split(':')[0]; return String(key).includes(':') && ID.test(g) ? g : null; }
  const g = value?.guildId;
  return typeof g === 'string' && ID.test(g) ? g : null;
}

/**
 * Splits `data` by the rules into { global, guilds: { [serverId]: partial } }. Neither shares objects
 * with `data` in a way that matters: callers serialize them straight away.
 */
export function splitData(data, rules) {
  let global = structuredClone(data);
  const guilds = {};
  const part = (g) => (guilds[g] ??= {});
  for (const { path, kind } of rules) {
    const container = get(data, path);
    if (Array.isArray(container)) {
      const keep = [];
      for (const item of container) {
        const g = ownerOf(kind, null, item);
        if (!g) { keep.push(item); continue; }
        if (!Array.isArray(get(part(g), path))) set(part(g), path, []);
        get(part(g), path).push(item);
      }
      global = set(global, path, structuredClone(keep));
    } else if (isObj(container)) {
      const keep = {};
      for (const [k, v] of Object.entries(container)) {
        const g = ownerOf(kind, k, v);
        if (g) {
          if (!path) part(g)[k] = v;
          else { if (!isObj(get(part(g), path))) set(part(g), path, {}); get(part(g), path)[k] = v; }
        } else keep[k] = v;
      }
      global = set(global, path, structuredClone(keep));
    }
  }
  // A server file only needs the rule paths; for path '' the whole partial is the server's object.
  return { global, guilds };
}

/** Adds one server's partial back into `data` (in place). Arrays are de-duplicated and kept in id/time order. */
export function mergeGuild(data, partial, rules) {
  for (const { path } of rules) {
    const from = get(partial, path);
    if (from == null) continue;
    const into = get(data, path);
    if (Array.isArray(from)) {
      const base = Array.isArray(into) ? into : [];
      const seen = new Set(base.map((x) => JSON.stringify(x)));
      for (const item of from) if (!seen.has(JSON.stringify(item))) { base.push(item); seen.add(JSON.stringify(item)); }
      if (base.every((x) => typeof x?.id === 'number')) base.sort((a, b) => a.id - b.id);
      else if (base.every((x) => x?.at != null)) base.sort((a, b) => (Date.parse(a.at) || a.at) - (Date.parse(b.at) || b.at));
      if (!Array.isArray(into)) data = set(data, path, base);
    } else if (isObj(from)) {
      if (!path) Object.assign(data, from);
      else if (isObj(into)) Object.assign(into, from);
      else set(data, path, { ...from });
    }
  }
  return data;
}

/** Removes one server's entries from `data` (in place); returns how many were removed. */
export function dropGuild(data, guildId, rules) {
  let removed = 0;
  for (const { path, kind } of rules) {
    const container = get(data, path);
    if (Array.isArray(container)) {
      for (let i = container.length - 1; i >= 0; i--) if (ownerOf(kind, null, container[i]) === guildId) { container.splice(i, 1); removed++; }
    } else if (isObj(container)) {
      for (const [k, v] of Object.entries(container)) if (ownerOf(kind, k, v) === guildId) { delete container[k]; removed++; }
    }
  }
  return removed;
}
