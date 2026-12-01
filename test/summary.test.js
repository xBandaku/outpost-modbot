import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StatsStore, buildSummary, lastDueTime, dayKey } from '../src/stats.js';
import { createContext } from '../src/context.js';
import { setupSummary } from '../src/features/summary.js';

const DAY = 864e5;
const tmpFile = () => join(mkdtempSync(join(tmpdir(), 'modbot-')), 'stats.json');

test('lastDueTime finds the most recent Monday 09:00 (local time)', () => {
  const wedNoon = new Date(2026, 11, 2, 12).getTime(); // Wed 2 Dec 2026
  assert.equal(new Date(lastDueTime(wedNoon, 1, 9)).toString(), new Date(2026, 10, 30, 9).toString());
  const monEarly = new Date(2026, 10, 30, 8).getTime(); // Mon before 9 → the Monday before
  assert.equal(new Date(lastDueTime(monEarly, 1, 9)).toString(), new Date(2026, 10, 23, 9).toString());
  const monLate = new Date(2026, 10, 30, 9, 5).getTime();
  assert.equal(new Date(lastDueTime(monLate, 1, 9)).toString(), new Date(2026, 10, 30, 9).toString());
});

test('StatsStore counts per day, totals a range, survives reload and prunes old days', () => {
  const path = tmpFile();
  const s = new StatsStore(path);
  const now = Date.now();
  s.bump('automod', 1, now);
  s.bump('automod', 2, now - DAY);
  s.bump('automod', 5, now - 100 * DAY);
  s.flush(now);
  const again = new StatsStore(path);
  assert.equal(again.totals(now - 2 * DAY, now + DAY).automod, 3);
  assert.equal(again.file.data.days[dayKey(now - 100 * DAY)], undefined, 'pruned');
});

test('buildSummary: counts actions, compares with last period, lists top mods and rules', () => {
  const to = Date.now();
  const from = to - 7 * DAY;
  const at = (daysAgo) => new Date(to - daysAgo * DAY).toISOString();
  const cases = [
    { type: 'warn', moderatorId: 'm1', at: at(1) }, { type: 'warn', moderatorId: 'm1', at: at(2) },
    { type: 'ban', moderatorId: 'm2', at: at(3) },
    { type: 'warn', moderatorId: 'm1', at: at(9) }, // last week
  ];
  const { title, lines } = buildSummary({
    cases, from, to, days: 7,
    stats: { automod: 6, 'automod:Spam': 4, 'automod:Invite link': 2, report: 2, ticketOpen: 1, ticketClose: 1, join: 5, leave: 1, verify: 4 },
    prevStats: { automod: 3, report: 0, join: 5 },
  });
  const text = lines.join('\n');
  assert.match(title, /Weekly mod summary/);
  assert.match(text, /⚠️ Warnings: \*\*2\*\* \(▲ 100%\)/);
  assert.match(text, /🔨 Bans: \*\*1\*\* 🆕/);
  assert.match(text, /<@m1> 2 · <@m2> 1/);
  assert.match(text, /Automod removals: \*\*6\*\* \(▲ 100%\) \(Spam 4, Invite link 2\)/);
  assert.match(text, /Joined \*\*5\*\* \(same\)/);
  assert.doesNotMatch(text, /Anti-nuke/, 'quiet sections are left out');
});

test('buildSummary: a quiet week says so', () => {
  const to = Date.now();
  const { lines } = buildSummary({ cases: [], stats: {}, prevStats: {}, from: to - 7 * DAY, to, days: 7 });
  assert.match(lines.join('\n'), /No moderation actions/);
});

test('weekly post: skipped on first run, posted once when due, not repeated', async () => {
  const posted = [];
  const logs = { id: 'logs', name: 'logs' };
  const guild = { id: 'g', channels: { find: (fn) => [logs].find(fn) } };
  const client = { guilds: new Map([['g', guild]]), channels: { send: async (id, p) => { posted.push(p); return {}; } } };
  const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
  const ctx = createContext({ client, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  setupSummary(ctx);
  const mon = new Date(2026, 10, 30, 10).getTime();
  await ctx.summaryTick(mon);
  assert.equal(posted.length, 0, 'first run only records the time');
  await ctx.summaryTick(mon + DAY);
  assert.equal(posted.length, 0, 'nothing new is due mid-week');
  await ctx.summaryTick(mon + 7 * DAY);
  assert.equal(posted.length, 1, 'next Monday posts');
  await ctx.summaryTick(mon + 7 * DAY + 3600e3);
  assert.equal(posted.length, 1, 'only once');
  assert.match(posted[0].embeds[0].data?.title ?? posted[0].embeds[0].title, /Weekly mod summary/);
});
