import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { whoisLines } from '../src/features/whois.js';
import { currentDeploy, commitsBetween, setupDeployNotice, githubStatus, repoOf } from '../src/features/deploynotice.js';

const NOW = Date.parse('2026-12-02T12:00:00Z');

test('whois: record card shows joins, roles, active punishments, warnings, cases, notes, level and alt match', () => {
  const member = {
    joinedAt: new Date('2026-11-30T10:00:00Z'), nick: 'Pan', guild: { id: 'g' },
    roles: { cache: new Map([['g', { id: 'g', position: 0 }], ['r1', { id: 'r1', position: 2 }], ['r2', { id: 'r2', position: 5 }]]) },
    communicationDisabledUntil: new Date(NOW + 3600e3),
  };
  const cases = [
    { id: 1, type: 'warn', reason: 'spam', at: '2026-12-01T00:00:00Z', moderatorId: 'm' },
    { id: 2, type: 'timeout', reason: 'more spam', at: '2026-12-01T01:00:00Z', moderatorId: 'm' },
    { id: 3, type: 'note', reason: 'watch them', at: '2026-12-01T02:00:00Z', moderatorId: 'm' },
  ];
  const text = whoisLines({
    userId: '1577088899409248256', member, cases, now: NOW,
    warnings: { active: 1, total: 3, expireDays: 30 }, punish: { muted: true, mutedUntil: null },
    level: { level: 4, xp: 320, rank: 2 }, alt: { name: 'Spammer', entry: { userId: 'x', at: NOW - 2 * 864e5 }, why: 'same name' },
  }).join('\n');
  assert.match(text, /nickname \*\*Pan\*\*/);
  assert.match(text, /Roles \(2\):\*\* <@&r2> <@&r1>/, 'highest first, @everyone left out');
  assert.match(text, /timed out until <t:\d+:R> · 🤐 muted \(until unmuted\)/);
  assert.match(text, /Warnings:\*\* 1 active \(3 total; older ones expired after 30 days\)/);
  assert.match(text, /Cases \(2\):\*\* ⚠️ 1 warn · 🔇 1 timeout/);
  assert.match(text, /`#2` 🔇 \*\*timeout\*\* · more spam/, 'newest case first');
  assert.match(text, /Staff notes \(1\):\*\*\n> watch them/);
  assert.match(text, /Level 4\*\* · 320 XP · rank #2/);
  assert.match(text, /Name looks like\*\* \*\*Spammer\*\*/);
});

test('whois: someone who left, with a clean record', () => {
  const text = whoisLines({ userId: '1577088899409248256', member: null, now: NOW }).join('\n');
  assert.match(text, /Not in the server/);
  assert.match(text, /Cases:\*\* none/);
  assert.doesNotMatch(text, /Active:/);
});

// A fake `git` for the deploy notice.
const fakeGit = (head, log = []) => async (_cmd, args) => {
  if (args[0] === 'log' && args[1] === '-1') return { stdout: `${args[3] ?? head}\nFix the starboard\n` };
  if (args[0] === 'log') return { stdout: log.join('\n') };
  throw new Error('unexpected');
};

test('currentDeploy prefers the hosting panel commit, else git; commitsBetween is empty when git does not know', async () => {
  const root = mkdtempSync(join(tmpdir(), 'modbot-dep-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.3.0' }));
  assert.deepEqual(await currentDeploy({ root, env: {}, exec: fakeGit('a'.repeat(40)) }), { commit: 'a'.repeat(40), subject: 'Fix the starboard', version: '1.3.0' });
  assert.equal((await currentDeploy({ root, env: { GIT_COMMIT: 'b'.repeat(40) }, exec: fakeGit('a'.repeat(40)) })).commit, 'b'.repeat(40));
  assert.equal((await currentDeploy({ root, env: {}, exec: async () => { throw new Error('no git'); } })).commit, null);
  assert.deepEqual(await commitsBetween(root, 'x', 'y', { exec: async () => { throw new Error('bad revision'); } }), []);
});

test('deploy notice: silent on first start and on a plain restart; posts once when the commit changes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'modbot-dep-'));
  const dataDir = join(root, 'data');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.3.0' }));
  const logged = [];
  const guild = { id: 'g' };
  const make = (head) => {
    const ctx = createContext({ client: { on() {}, guilds: new Map([['g', guild]]) }, config: { channels: { automodLog: 'automod' } }, dataDir });
    ctx.withGuild = (_g, fn) => fn();
    ctx.log = async (_g, ch, card) => logged.push([ch, card]);
    ctx.card = (c) => c;
    setupDeployNotice(ctx, { root, env: {}, exec: fakeGit(head, ['c'.repeat(7) + ' Fix the starboard', 'd'.repeat(7) + ' Add !whois']) });
    return ctx;
  };
  assert.equal(await make('1'.repeat(40)).deployCheck(), null, 'first start: nothing to compare with');
  assert.equal(await make('1'.repeat(40)).deployCheck(), null, 'same commit: plain restart');
  const card = await make('2'.repeat(40)).deployCheck();
  assert.equal(logged.length, 1);
  assert.equal(logged[0][0], 'automod');
  assert.match(card.title, /Updated to `2222222`/);
  assert.match(card.details[0], /New since `1111111`[\s\S]*Fix the starboard[\s\S]*Add !whois/);
});

// A fake GitHub API: main is at `head`, and `ahead` commits ahead of whatever is compared.
const fakeGithub = (head, ahead) => async (url) => {
  if (url.endsWith('/commits/main')) return { ok: true, json: async () => ({ sha: head, commit: { message: 'Add !whois\n\nlong body' } }) };
  if (url.includes('/compare/')) return { ok: true, json: async () => ({ ahead_by: ahead }) };
  return { ok: false, status: 404 };
};

test('githubStatus: latest commit on main and how far behind the bot is', async () => {
  assert.deepEqual(await githubStatus('o/r', 'main', 'f'.repeat(40), { fetchFn: fakeGithub('f'.repeat(40), 9) }), { sha: 'f'.repeat(40), subject: 'Add !whois', behind: 0 });
  assert.equal((await githubStatus('o/r', 'main', 'a'.repeat(40), { fetchFn: fakeGithub('f'.repeat(40), 3) })).behind, 3);
  assert.equal(await githubStatus('o/r', 'main', 'a', { fetchFn: async () => ({ ok: false, status: 403 }) }), null, 'rate-limited: left out');
  assert.equal(await githubStatus(null, 'main', 'a', { fetchFn: fakeGithub('f', 0) }), null);
  const exec = async () => ({ stdout: 'https://github.com/xBandaku/outpost-modbot.git\n' });
  assert.equal(await repoOf('.', null, { exec }), 'xBandaku/outpost-modbot');
  assert.equal(await repoOf('.', 'me/other', { exec }), 'me/other');
});

test('deploy watch: warns once in the bot log when GitHub stays ahead for 15 minutes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'modbot-dep-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.3.0' }));
  const logged = [];
  const channels = [{ id: 'bl', name: 'Bot Logs', type: 0 }];
  const guild = { id: 'g', channels: { find: (fn) => channels.find(fn) } };
  const ctx = createContext({ client: { on() {}, guilds: new Map([['g', guild]]) }, config: { channels: { automodLog: 'automod' }, logging: { routes: { bot: 'Bot Logs' } }, deploy: { repo: 'o/r' } }, dataDir: join(root, 'data') });
  ctx.withGuild = (_g, fn) => fn();
  ctx.log = async (_g, ch, card) => logged.push([ch, card]);
  ctx.card = (c) => c;
  setupDeployNotice(ctx, { root, env: { GIT_COMMIT: 'a'.repeat(40) }, exec: fakeGit('a'.repeat(40)), fetchFn: fakeGithub('f'.repeat(40), 2) });
  await ctx.deployCheck();
  assert.match(ctx.githubLine(), /GitHub main:\*\* `fffffff` Add !whois · ⏳ the bot is \*\*2\*\* commits behind/);
  const t0 = Date.now();
  assert.equal(await ctx.deployWatch(t0), null, 'just noticed: wait');
  const card = await ctx.deployWatch(t0 + 16 * 60e3);
  assert.match(card.title, /GitHub has newer code/);
  assert.equal(logged.at(-1)[0], 'Bot Logs', 'goes to the bot log channel');
  assert.equal(await ctx.deployWatch(t0 + 30 * 60e3), null, 'only once per GitHub commit');
});
