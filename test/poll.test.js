import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePoll, formatResults, NUMBERS } from '../src/poll.js';
import { createContext } from '../src/context.js';
import { setupPolls } from '../src/features/poll.js';

test('parsePoll: options, yes/no, durations and errors', () => {
  const p = parsePoll(['1d', 'Best', 'snack?', '|', 'Chips', '|', 'Cookies', '|', 'Fruit']);
  assert.equal(p.question, 'Best snack?');
  assert.deepEqual(p.options.map((o) => [o.emoji, o.label]), [[NUMBERS[0], 'Chips'], [NUMBERS[1], 'Cookies'], [NUMBERS[2], 'Fruit']]);
  assert.equal(p.ms, 864e5);
  const yn = parsePoll(['Pizza', 'tonight?']);
  assert.deepEqual(yn.options.map((o) => o.label), ['Yes', 'No']);
  assert.equal(yn.ms, null);
  assert.match(parsePoll(['Q', '|', 'only one']).error, /at least 2/);
  assert.match(parsePoll(['Q', ...Array.from({ length: 11 }, (_, i) => `| o${i}`)]).error, /At most 10/);
  assert.match(parsePoll(['60d', 'Q']).error, /30 days/);
  assert.match(parsePoll([]).error, /question/);
});

test('formatResults: percentages, bars and the winner', () => {
  const { lines, total } = formatResults([{ emoji: '👍', label: 'Yes' }, { emoji: '👎', label: 'No' }], [3, 1]);
  assert.equal(total, 4);
  assert.match(lines[0], /Yes\*\* 🏆\n`███████?█?░+` 75% \(3 votes\)/);
  assert.match(lines[1], /25% \(1 vote\)/);
  assert.doesNotMatch(formatResults([{ emoji: 'a', label: 'A' }], [0]).lines[0], /🏆/, 'no winner with no votes');
});

function world() {
  const handlers = new Map();
  const sent = [];
  const removed = [];
  const edited = [];
  const votes = { [NUMBERS[0]]: [{ id: 'a' }, { id: 'b' }, { id: 'bot', bot: true }], [NUMBERS[1]]: [{ id: 'c' }] };
  const pollsChannel = { id: 'pollsCh', name: 'polls' };
  const guild = { id: 'g', channels: { find: (fn) => [pollsChannel].find(fn) }, roles: { find: () => ({ id: 'pollRole', name: 'Polls' }) } };
  const msg = {
    id: 'poll1', react: async () => {},
    fetchReactionUsersPage: async (e) => ({ users: votes[e] ?? [], hasMore: false }),
    edit: async (p) => edited.push(p), removeReaction: async (e, u) => removed.push([e, u]),
  };
  const client = {
    on: (e, fn) => handlers.set(e, fn), user: { id: 'bot' }, guilds: new Map([['g', guild]]),
    channels: { send: async (id, p) => { sent.push({ id, p }); return msg; }, fetchMessage: async () => msg },
  };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: {} }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  setupPolls(ctx);
  const replies = [];
  const run = (name, args) => ctx.commands.get(name).run({ guild, args, moderator: { user: { username: 'Mod' } }, message: { id: 'cmd', channelId: 'hangout', reply: async (t) => replies.push(t), delete: async () => {} } });
  return { msg, run, sent, removed, edited, replies, react: handlers.get('messageReactionAdd') };
}

test('!poll posts in #polls with a role ping, and !endpoll counts votes without bots', async () => {
  const w = world();
  await w.run('poll', ['Best', 'snack?', '|', 'Chips', '|', 'Cookies']);
  assert.equal(w.sent[0].id, 'pollsCh');
  assert.equal(w.sent[0].p.content, '<@&pollRole>');
  assert.match(w.replies[0], /Poll posted in <#pollsCh>/);
  await w.run('endpoll', []);
  const card = w.edited[0].embeds[0].data ?? w.edited[0].embeds[0];
  assert.match(card.description, /Chips\*\* 🏆/);
  assert.match(card.description, /\*\*3\*\* votes in total/);
  assert.match(w.replies.at(-1), /3 vote/);
  await w.run('endpoll', []);
  assert.match(w.replies.at(-1), /No running poll/, 'cannot end twice');
});

test('single choice: a new vote removes the same person\'s other votes', async () => {
  const w = world();
  await w.run('poll', ['Q', '|', 'A', '|', 'B', '|', 'C']);
  await w.react({ emoji: { name: NUMBERS[1] }, userId: 'u1', messageId: 'poll1', channelId: 'pollsCh' });
  assert.deepEqual(w.removed, [[NUMBERS[0], 'u1'], [NUMBERS[2], 'u1']]);
  w.removed.length = 0;
  await w.react({ emoji: { name: '🍕' }, userId: 'u1', messageId: 'poll1', channelId: 'pollsCh' });
  assert.deepEqual(w.removed, [['🍕', 'u1']], 'stray emoji removed');
});

test('a failed vote lookup leaves the poll open for a complete recount', async () => {
  const w = world();
  await w.run('poll', ['Best?', '|', 'Chips', '|', 'Cookies']);
  const fetch = w.msg.fetchReactionUsersPage;
  w.msg.fetchReactionUsersPage = async () => { throw new Error('vote lookup failed'); };
  await assert.rejects(w.run('endpoll', []), /vote lookup failed/);
  assert.equal(w.edited.length, 0);
  w.msg.fetchReactionUsersPage = fetch;
  await w.run('endpoll', []);
  assert.match(w.replies.at(-1), /3 vote/);
});

test('overlapping poll closures publish one result and announcement', async () => {
  const w = world();
  await w.run('poll', ['Q?']);
  await Promise.all([w.run('endpoll', []), w.run('endpoll', [])]);
  assert.equal(w.edited.length, 1);
  assert.equal(w.sent.filter(({ p }) => typeof p === 'string' && p.includes('has ended')).length, 1);
});
