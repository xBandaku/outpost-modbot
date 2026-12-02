import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags as P } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupRouter, helpPages, PREV, NEXT, CLOSE } from '../src/router.js';

/** The visible text of a reply: plain content, or an embed's title, description and footer. */
const txt = (r) => (typeof r === 'string' ? r : [r?.content, ...(r?.embeds ?? []).map((e) => { const j = e.toJSON?.() ?? e; return [j.title, j.description, j.footer?.text].filter(Boolean).join('\n'); })].filter(Boolean).join('\n'));

function world({ staff = false, config: extra = {} } = {}) {
  const config = { prefix: '!', roles: { exempt: [] }, channels: {}, autoDelete: {}, ...extra };
  const sentElsewhere = [];
  const client = { on() {}, user: { id: 'bot' }, guilds: new Map(), channels: { send: async (id, t) => { sentElsewhere.push(t); return { id: 'x' }; } } };
  const ctx = createContext({ client, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-r-')) });
  ctx.onUserMessage = async () => false;
  const ran = [];
  ctx.command({ name: 'rank', usage: 'rank [@user]', description: 'your level', run: async ({ args }) => ran.push(['rank', args]) });
  ctx.command({ name: 'warn', usage: 'warn @user reason', description: 'warn someone', perm: P.ModerateMembers, run: async () => ran.push(['warn']) });
  ctx.command({ name: 'freegames', usage: 'freegames', description: 'free games', run: async () => ran.push(['freegames']) });
  const router = setupRouter(ctx);
  const member = { id: 'u', permissions: { has: () => staff } };
  const guild = { id: 'g', members: { resolve: async () => member } };
  const replies = [];
  const send = (content) => router.onMessage({ id: 'm', content, guildId: 'g', channelId: 'c', author: { id: 'u', bot: false }, guild, member, reply: async (t) => { replies.push(t); return { id: 'r', delete: async () => {} }; } });
  return { send, ran, replies, sentElsewhere, ctx };
}

test('"/rank" runs the bot command like "!rank"; the app\'s own /kick and plain text are ignored', async () => {
  const w = world();
  await w.send('/rank @a');
  await w.send('!rank');
  await w.send('/kick @a');
  await w.send('just chatting /rank');
  assert.deepEqual(w.ran, [['rank', ['@a']], ['rank', []]]);
  assert.equal(w.replies.length, 0);
});

test('a mistyped command gets "did you mean" with only commands you can use; short junk stays silent', async () => {
  const w = world();
  await w.send('!frregames');
  assert.match(w.replies[0], /Did you mean `!freegames`\?/);
  await w.send('!wanr');
  assert.equal(w.replies.length, 1, 'warn is staff-only, so not suggested to a member');
  await w.send('!!!');
  await w.send('!lo');
  assert.equal(w.replies.length, 1);
  const staff = world({ staff: true });
  await staff.send('!wanr');
  assert.match(staff.replies[0], /`!warn`/);
  const off = world({ config: { commandSuggestions: false } });
  await off.send('!frregames');
  assert.equal(off.replies.length, 0);
});

test('!help <command> explains one command, including the permission and /form', async () => {
  const w = world({ staff: true });
  await w.send('!help warn');
  assert.match(txt(w.replies[0]), /\*\*!warn @user reason\*\*\nWarn someone\.\nAlso works as `\/warn @user reason`\.\n🔒 Needs the \*\*Moderate Members\*\* permission\./);
  await w.send('/help rnak');
  assert.match(w.replies[1], /no `!rnak` command\. Did you mean `!rank`\?/);
  await w.send('!help');
  assert.match(txt(w.replies[2]), /!help <command>` shows details[\s\S]*work with `\/`/);
});

test('permission check still applies to the /form', async () => {
  const w = world();
  await w.send('/warn @a spam');
  assert.deepEqual(w.ran, []);
  assert.match(w.replies[0], /don't have permission/);
});

test('helpPages: one category per page in a fixed order; a long category is split into "(continued)" pages', () => {
  const cmds = [
    { name: 'kick', usage: 'kick @u', description: 'kick', category: 'Moderation' },
    { name: 'rank', usage: 'rank', description: 'level', category: 'Fun' },
    { name: 'report', usage: 'report', description: 'report', category: 'General' },
    ...Array.from({ length: 40 }, (_, i) => ({ name: `s${i}`, usage: `setting${i} <value>`, description: 'x'.repeat(60), category: 'Setup' })),
  ];
  const pages = helpPages(cmds, '!', 1500);
  assert.deepEqual(pages.map((p) => p.title), ['General', 'Fun', 'Moderation', 'Setup', 'Setup (continued)', 'Setup (continued)']);
  assert.ok(pages.every((p) => p.lines.join('\n').length <= 1500), 'every page fits');
  assert.equal(pages.flatMap((p) => p.lines).join('\n').match(/!setting\d+/g).length, 40, 'nothing lost between pages');
});

test('!help pages: arrows react, only the asker turns pages, wraps around, "!help 2" and "!help moderation" jump', async () => {
  const edits = [];
  const removed = [];
  const reacted = [];
  const msg = { edit: async (b) => edits.push(txt(b)), removeReaction: async (e, u) => removed.push([e, u]) };
  const client = { on() {}, user: { id: 'bot' }, guilds: new Map(), channels: { send: async () => ({ id: 'x' }), fetchMessage: async () => msg } };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: {}, autoDelete: {} }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-h-')) });
  ctx.onUserMessage = async () => false;
  ctx.command({ name: 'rank', usage: 'rank', description: 'level', category: 'Fun', run: async () => {} });
  ctx.command({ name: 'kick', usage: 'kick @u', description: 'kick', category: 'Moderation', run: async () => {} });
  const router = setupRouter(ctx);
  const member = { id: 'u', permissions: { has: () => true } };
  const guild = { id: 'g', members: { resolve: async () => member } };
  let replyText;
  const reply = async (t) => { replyText = txt(t); return { id: 'helpmsg', react: async (e) => reacted.push(e) }; };
  const send = (content) => router.onMessage({ id: 'm', content, guildId: 'g', channelId: 'c', author: { id: 'u', bot: false }, guild, member, reply });

  await send('!help');
  assert.deepEqual(reacted, [PREV, NEXT, CLOSE]);
  const total = Number(replyText.match(/Page 1\/(\d+)/)[1]);
  assert.ok(total >= 3, 'General, Fun, Moderation');
  const page = (n) => new RegExp(`Page ${n}/${total} `);

  assert.equal(await ctx.turnHelpPage({ messageId: 'helpmsg', channelId: 'c', userId: 'someone-else', emoji: { name: NEXT } }), false, 'not yours');
  assert.equal(edits.length, 0);
  assert.equal(await ctx.turnHelpPage({ messageId: 'helpmsg', channelId: 'c', userId: 'u', emoji: { name: '▶' } }), true, 'arrow without FE0F works too');
  assert.match(edits.at(-1), page(2));
  await ctx.turnHelpPage({ messageId: 'helpmsg', channelId: 'c', userId: 'u', emoji: { name: PREV } });
  await ctx.turnHelpPage({ messageId: 'helpmsg', channelId: 'c', userId: 'u', emoji: { name: PREV } });
  assert.match(edits.at(-1), page(total), 'back from page 1 wraps to the last page');
  assert.ok(removed.some(([, u]) => u === 'someone-else') && removed.some(([, u]) => u === 'u'), 'reactions are taken back off');

  await send('!help 2');
  assert.match(replyText, page(2));
  await send('!help moderation');
  assert.match(replyText, /^🛡️ Moderation\n/);
  assert.match(replyText, /!kick @u/);
});

test('!help: ❌ from the asker deletes the help and the !help message; an idle help deletes itself', async () => {
  const deleted = [];
  const make = (timeoutSeconds) => {
    const client = { on() {}, user: { id: 'bot' }, guilds: new Map(), channels: { send: async () => ({ id: 'x' }), fetchMessage: async (_c, id) => ({ id, delete: async () => deleted.push(id), removeReaction: async () => {}, edit: async () => {} }) } };
    const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: {}, autoDelete: {}, help: { timeoutSeconds } }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-hc-')) });
    ctx.onUserMessage = async () => false;
    ctx.command({ name: 'rank', usage: 'rank', description: 'level', category: 'Fun', run: async () => {} });
    const router = setupRouter(ctx);
    const member = { id: 'u', permissions: { has: () => true } };
    const guild = { id: 'g', members: { resolve: async () => member } };
    const reply = async () => ({ id: 'help1', react: async () => {} });
    const send = () => router.onMessage({ id: 'cmd1', content: '!help', guildId: 'g', channelId: 'c', author: { id: 'u', bot: false }, guild, member, reply });
    return { ctx, send };
  };
  const a = make(0);
  await a.send();
  assert.equal(await a.ctx.turnHelpPage({ messageId: 'help1', channelId: 'c', userId: 'someone-else', emoji: { name: CLOSE } }), false, 'only the asker can close it');
  assert.equal(await a.ctx.turnHelpPage({ messageId: 'help1', channelId: 'c', userId: 'u', emoji: { name: CLOSE } }), true);
  assert.deepEqual(deleted, ['help1', 'cmd1']);

  deleted.length = 0;
  const b = make(0.05); // 50 ms
  await b.send();
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(deleted, ['help1', 'cmd1'], 'closed itself after going idle');
});
