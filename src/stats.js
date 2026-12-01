// Daily event counters for the weekly mod summary, plus the pure code that builds the summary.
import { JsonFile } from './jsonfile.js';

const DAY = 864e5;
const KEEP_DAYS = 70;

/** Local calendar day, e.g. "2026-12-01". The summary follows the PC's own clock. */
export const dayKey = (t = Date.now()) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export class StatsStore {
  constructor(path) {
    this.file = new JsonFile(path, { days: {}, lastSummary: null });
    this.dirty = false;
  }

  /** Counts one event. `name` like "automod" or "automod:Spam". Saved in batches by flush(). */
  bump(name, n = 1, now = Date.now()) {
    const day = (this.file.data.days[dayKey(now)] ??= {});
    day[name] = (day[name] ?? 0) + n;
    this.dirty = true;
  }

  /** Totals per event name over [from, to). */
  totals(from, to) {
    const out = {};
    for (let t = from; t < to; t += DAY) {
      for (const [k, v] of Object.entries(this.file.data.days[dayKey(t)] ?? {})) out[k] = (out[k] ?? 0) + v;
    }
    return out;
  }

  flush(now = Date.now()) {
    const cutoff = dayKey(now - KEEP_DAYS * DAY);
    for (const k of Object.keys(this.file.data.days)) if (k < cutoff) { delete this.file.data.days[k]; this.dirty = true; }
    if (!this.dirty) return;
    this.file.save();
    this.dirty = false;
  }

  get lastSummary() { return this.file.data.lastSummary; }
  set lastSummary(v) { this.file.data.lastSummary = v; this.file.save(); }
}

/** Start (local midnight) of the most recent `weekday` (0 = Sunday … 6 = Saturday) at `hour`, at or before `now`. */
export function lastDueTime(now, weekday, hour) {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() - weekday + 7) % 7));
  if (d.getTime() > now) d.setDate(d.getDate() - 7);
  return d.getTime();
}

const trend = (now, before) => {
  if (!before && !now) return '';
  if (!before) return ' 🆕';
  const pct = Math.round(((now - before) / before) * 100);
  return pct === 0 ? ' (same)' : ` (${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}%)`;
};

/**
 * Builds the summary text from cases (CaseStore entries) and event totals for this period and the one before.
 * Returns { title, lines } so the caller can put it in a card.
 */
export function buildSummary({ cases, stats, prevStats, from, to, days }) {
  const inRange = (c, a, b) => { const t = Date.parse(c.at); return t >= a && t < b; };
  const now = cases.filter((c) => inRange(c, from, to));
  const before = cases.filter((c) => inRange(c, from - (to - from), from));
  const count = (list, type) => list.filter((c) => c.type === type).length;
  const s = (k) => stats[k] ?? 0;
  const p = (k) => prevStats[k] ?? 0;

  const actionTypes = [['warn', '⚠️ Warnings'], ['timeout', '🔇 Timeouts'], ['mute', '🤐 Mutes'], ['kick', '👢 Kicks'], ['ban', '🔨 Bans'], ['unban', '✅ Unbans'], ['note', '📌 Notes']];
  const actions = actionTypes
    .map(([t, label]) => [label, count(now, t), count(before, t)])
    .filter(([, n, b]) => n || b)
    .map(([label, n, b]) => `${label}: **${n}**${trend(n, b)}`);

  const byMod = {};
  for (const c of now) if (c.type !== 'automod' && c.moderatorId) byMod[c.moderatorId] = (byMod[c.moderatorId] ?? 0) + 1;
  const topMods = Object.entries(byMod).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, n]) => `<@${id}> ${n}`);

  const rules = Object.entries(stats).filter(([k]) => k.startsWith('automod:')).sort((a, b) => b[1] - a[1]).slice(0, 4)
    .map(([k, n]) => `${k.slice(8)} ${n}`);

  const lines = [
    '**🛡️ Moderation**',
    actions.length ? actions.join('\n') : 'No moderation actions. 🎉',
    topMods.length ? `👮 **Most active:** ${topMods.join(' · ')}` : null,
    '',
    '**🤖 Automatic**',
    `Automod removals: **${s('automod')}**${trend(s('automod'), p('automod'))}${rules.length ? ` (${rules.join(', ')})` : ''}`,
    s('aiFlag') || p('aiFlag') ? `AI flags: **${s('aiFlag')}**${trend(s('aiFlag'), p('aiFlag'))}` : null,
    s('honeypot') ? `Honeypot catches: **${s('honeypot')}**` : null,
    s('evasion') ? `Mute evasions blocked: **${s('evasion')}**` : null,
    s('altFlag') ? `Possible ban-evasion alts flagged: **${s('altFlag')}**` : null,
    s('raid') ? `🚨 Raid alerts: **${s('raid')}**` : null,
    s('antinuke') ? `⚠️ Anti-nuke triggered: **${s('antinuke')}**` : null,
    '',
    '**📬 Support**',
    `Reports: **${s('report')}**${trend(s('report'), p('report'))} · Tickets: **${s('ticketOpen')}** opened, **${s('ticketClose')}** closed · Modmail: **${s('modmailOpen')}** opened`,
    s('appealOpen') || s('appealAccept') || s('appealDeny') ? `Ban appeals: **${s('appealOpen')}** received, **${s('appealAccept')}** accepted, **${s('appealDeny')}** denied` : null,
    '',
    '**👥 Members**',
    `Joined **${s('join')}**${trend(s('join'), p('join'))} · Left **${s('leave')}** · Verified **${s('verify')}**${s('verifyRefused') ? ` · Refused (new accounts) **${s('verifyRefused')}**` : ''}`,
  ].filter((l) => l !== null);

  const fmt = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return { title: `📊 ${days === 7 ? 'Weekly' : `${days}-day`} mod summary · ${fmt(from)} – ${fmt(to - 1)}`, lines };
}
