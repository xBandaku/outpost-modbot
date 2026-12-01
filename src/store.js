// Warnings saved to a JSON file so they survive bot restarts.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class WarningStore {
  constructor(path) {
    this.path = path;
    this.data = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  }

  key(guildId, userId) {
    return `${guildId}:${userId}`;
  }

  list(guildId, userId) {
    return this.data[this.key(guildId, userId)] ?? [];
  }

  add(guildId, userId, { reason, moderatorId }) {
    const key = this.key(guildId, userId);
    const entry = { reason, moderatorId, at: new Date().toISOString() };
    this.data[key] = [...(this.data[key] ?? []), entry];
    this.save();
    return this.data[key].length;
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
