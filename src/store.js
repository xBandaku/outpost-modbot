// Warnings saved to a JSON file so they survive bot restarts.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class WarningStore {
  /** expireDays: warnings older than this stop counting toward penalties (0 or null = never). */
  constructor(path, { expireDays = 0 } = {}) {
    this.path = path;
    this.expireDays = expireDays;
    this.data = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  }

  key(guildId, userId) {
    return `${guildId}:${userId}`;
  }

  list(guildId, userId) {
    return this.data[this.key(guildId, userId)] ?? [];
  }

  isExpired(warning, now = Date.now()) {
    return this.expireDays > 0 && now - Date.parse(warning.at) > this.expireDays * 864e5;
  }

  /** Warnings that still count. Expired ones stay in the file as history. */
  active(guildId, userId, now = Date.now()) {
    return this.list(guildId, userId).filter((w) => !this.isExpired(w, now));
  }

  /** Adds a warning and returns how many are active now. */
  add(guildId, userId, { reason, moderatorId }) {
    const key = this.key(guildId, userId);
    const entry = { reason, moderatorId, at: new Date().toISOString() };
    this.data[key] = [...(this.data[key] ?? []), entry];
    this.save();
    return this.active(guildId, userId).length;
  }

  /** Removes the newest `n` active warnings. Returns how many were removed. */
  pardon(guildId, userId, n = 1) {
    const list = this.list(guildId, userId);
    const removed = [];
    for (let i = list.length - 1; i >= 0 && removed.length < n; i--) {
      if (!this.isExpired(list[i])) removed.push(i);
    }
    if (!removed.length) return 0;
    this.data[this.key(guildId, userId)] = list.filter((_, i) => !removed.includes(i));
    this.save();
    return removed.length;
  }

  clear(guildId, userId) {
    const count = this.list(guildId, userId).length;
    delete this.data[this.key(guildId, userId)];
    this.save();
    return count;
  }

  // Write to a temp file, then rename, so a crash mid-write can't corrupt the file.
  save() {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.path);
  }
}
