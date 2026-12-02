// Tiny JSON file store: loads once, saves atomically (temp file + rename) so a crash can't corrupt it.
//
// Files listed in partitions.js are stored per server: data/<file>.json keeps what belongs to no server,
// data/servers/<serverId>/<file>.json keeps each server's part. `.data` is still one merged object, so
// features don't know or care. See partitions.js for the rules.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, readdirSync, rmSync, copyFileSync, statSync, cpSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { PARTITIONS, splitData, mergeGuild, dropGuild } from './partitions.js';

const ID = /^\d{5,}$/;
const writeAtomic = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
};
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** Every partitioned store that's open, so a server's data can be archived or restored everywhere at once. */
export const openStores = new Set();

export class JsonFile {
  constructor(path, fallback) {
    this.path = path;
    this.name = basename(path);
    this.rules = PARTITIONS[this.name] ?? null;
    this.serversDir = join(dirname(path), 'servers');
    this.written = new Map(); // file path -> last text written (skip rewriting unchanged files)
    this.data = existsSync(path) ? readJson(path) : structuredClone(fallback);
    if (!this.rules) return;

    // Per-server parts saved by earlier runs.
    let foundParts = false;
    for (const g of this.#serverIds()) {
      const file = join(this.serversDir, g, this.name);
      if (!existsSync(file)) continue;
      foundParts = true;
      try {
        this.data = mergeGuild(this.data, readJson(file), this.rules);
      } catch (err) {
        // Unreadable (truncated, sync conflict...): move it aside so the next save can't delete or overwrite it.
        const aside = `${file}.corrupt-${Date.now()}`;
        try { renameSync(file, aside); } catch { /* leave it; the warning still says what happened */ }
        console.warn(`[data] ${file} could not be read (${err.message}); kept as ${basename(aside)} for recovery.`);
      }
    }
    // First run with per-server storage: keep an untouched copy of the old single file before it's split.
    if (!foundParts && existsSync(path)) {
      const { guilds } = splitData(this.data, this.rules);
      if (Object.keys(guilds).length) {
        const keep = join(dirname(path), 'pre-split', this.name);
        if (!existsSync(keep)) { mkdirSync(dirname(keep), { recursive: true }); copyFileSync(path, keep); }
      }
    }
    openStores.add(this);
  }

  #serverIds() {
    return existsSync(this.serversDir) ? readdirSync(this.serversDir).filter((n) => ID.test(n)) : [];
  }

  save() {
    if (!this.rules) return writeAtomic(this.path, JSON.stringify(this.data, null, 2));
    const { global, guilds } = splitData(this.data, this.rules);
    const write = (file, obj) => {
      const text = JSON.stringify(obj, null, 2);
      if (this.written.get(file) === text) return;
      writeAtomic(file, text);
      this.written.set(file, text);
    };
    for (const [g, part] of Object.entries(guilds)) write(join(this.serversDir, g, this.name), part);
    // A server whose entries are all gone: remove its file (and its folder once empty).
    for (const g of this.#serverIds()) {
      if (guilds[g]) continue;
      const file = join(this.serversDir, g, this.name);
      if (existsSync(file)) { rmSync(file, { force: true }); this.written.delete(file); }
      try { if (!readdirSync(join(this.serversDir, g)).length) rmSync(join(this.serversDir, g), { recursive: true, force: true }); } catch { /* gone */ }
    }
    write(this.path, global);
  }

  /** Drops one server's entries from memory and disk (callers archive the folder first). */
  forget(guildId) {
    if (!this.rules) return 0;
    const n = dropGuild(this.data, guildId, this.rules);
    this.save();
    return n;
  }

  /** Merges a server's archived part back in (when the bot rejoins a server it left). */
  restore(_guildId, fromDir) {
    if (!this.rules) return false;
    const file = join(fromDir, this.name);
    if (!existsSync(file)) return false;
    this.data = mergeGuild(this.data, readJson(file), this.rules);
    this.save();
    return true;
  }
}

/** Saves every open per-server store (before an export or backup, so files are current). */
export function saveAll() {
  for (const s of openStores) { try { s.save(); } catch (err) { console.warn(`[data] ${s.name}: ${err.message}`); } }
}

/** Bytes used per server folder (for !botstatus). */
export function serverSizes(dataDir) {
  const dir = join(dataDir, 'servers');
  if (!existsSync(dir)) return {};
  const out = {};
  for (const g of readdirSync(dir).filter((n) => ID.test(n))) {
    out[g] = readdirSync(join(dir, g)).reduce((sum, f) => sum + statSync(join(dir, g, f)).size, 0);
  }
  return out;
}

/**
 * The bot left a server: copy its folder to data/servers/_left/<id>/ (with the date), then drop its data.
 * Rejoining within `keepDays` brings it back; older archives are deleted by pruneArchives().
 */
export function archiveGuild(dataDir, guildId, now = Date.now()) {
  const from = join(dataDir, 'servers', guildId);
  const to = join(dataDir, 'servers', '_left', guildId);
  if (existsSync(from)) {
    rmSync(to, { recursive: true, force: true });
    cpSync(from, to, { recursive: true });
    writeFileSync(join(to, '_archived.json'), JSON.stringify({ guildId, at: now }));
  }
  let removed = 0;
  for (const s of openStores) if (dirname(s.path) === dataDir) removed += s.forget(guildId);
  return { archived: existsSync(to), removed };
}

/** The bot is back in a server it left: restore the archive, if there is one. */
export function restoreGuild(dataDir, guildId) {
  const dir = join(dataDir, 'servers', '_left', guildId);
  if (!existsSync(dir)) return 0;
  let restored = 0;
  for (const s of openStores) if (dirname(s.path) === dataDir && s.restore(guildId, dir)) restored++;
  rmSync(dir, { recursive: true, force: true });
  return restored;
}

/** Deletes archives of servers the bot left more than `keepDays` ago. Returns the IDs deleted. */
export function pruneArchives(dataDir, keepDays = 30, now = Date.now()) {
  const dir = join(dataDir, 'servers', '_left');
  if (!existsSync(dir)) return [];
  const gone = [];
  for (const g of readdirSync(dir)) {
    let at;
    try { at = readJson(join(dir, g, '_archived.json')).at; } catch { at = 0; }
    if (now - at > keepDays * 864e5) { rmSync(join(dir, g), { recursive: true, force: true }); gone.push(g); }
  }
  return gone;
}
