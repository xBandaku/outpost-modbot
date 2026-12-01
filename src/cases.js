// Numbered moderation cases: every warn, timeout, mute, kick and ban gets a case number.
import { JsonFile } from './jsonfile.js';

export const CASE_ICONS = {
  warn: '⚠️', timeout: '🔇', untimeout: '🔊', mute: '🤐', unmute: '🗣️',
  kick: '👢', ban: '🔨', unban: '✅', automod: '🤖', note: '📌', softban: '🧹',
};

export class CaseStore {
  constructor(path) {
    this.file = new JsonFile(path, { next: 1, cases: [] });
  }

  /** Records a case and returns it (with its number). */
  add(guildId, { userId, type, moderatorId, reason, duration = null }) {
    const entry = {
      id: this.file.data.next++,
      guildId, userId, type, moderatorId,
      reason: reason || 'No reason given',
      duration,
      at: new Date().toISOString(),
    };
    this.file.data.cases.push(entry);
    this.file.save();
    return entry;
  }

  get(guildId, id) {
    return this.file.data.cases.find((c) => c.guildId === guildId && c.id === id) ?? null;
  }

  /** Changes a case's reason, keeping the old one in `edits`. Returns { case, old } or null. */
  editReason(guildId, id, reason, editorId) {
    const c = this.get(guildId, id);
    if (!c) return null;
    const old = c.reason;
    c.reason = reason;
    (c.edits ??= []).push({ by: editorId, at: new Date().toISOString(), old });
    this.file.save();
    return { case: c, old };
  }

  forUser(guildId, userId) {
    return this.file.data.cases.filter((c) => c.guildId === guildId && c.userId === userId);
  }
}

/** One line per case, newest first, for !history. */
export function formatHistory(cases, limit = 15) {
  return [...cases]
    .reverse()
    .slice(0, limit)
    .map((c) => `\`#${c.id}\` ${CASE_ICONS[c.type] ?? '•'} **${c.type}**${c.duration ? ` (${c.duration})` : ''}: ${c.reason}${c.edits?.length ? ' *(edited)*' : ''} · ${c.at.slice(0, 10)}`);
}
