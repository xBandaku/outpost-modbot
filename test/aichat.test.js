import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { setupAiChat, AICHAT_DEFAULTS } from '../src/features/aichat.js';
import { createChatProvider, sanitizeReply, chatKey } from '../src/aichat.js';

function world({ enabled = true, channels = [], provider, env = {} } = {}) {
  const calls = [];
  const config = { prefix: '!', roles: { exempt: [] }, channels: {}, automod: { bannedWords: ['badword'] }, aiChat: { ...AICHAT_DEFAULTS, enabled, channels, cooldownSeconds: 20 } };
  const client = { on() {}, user: { id: '999' }, guilds: new Map(), channels: { get: (id) => ({ id, name: id === '555' ? 'ask-the-bot' : 'general' }) } };
  const ctx = createContext({ client, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-ai-')) });
  ctx.settings = { set: (g, path, v) => { const k = path.split('.')[1]; config.aiChat[k] = v; } };
  setupAiChat(ctx, { env, provider: provider ?? (async (msgs) => { calls.push(msgs); return 'Hi there! @everyone <@123> see discord.gg/abc'; }) });
  const replies = [];
  const msg = (content, { user = 'u1', channelId = '222', id = String(Math.random()) } = {}) => ({ id, content, guildId: 'g', channelId, author: { id: user, username: user }, reply: async (t) => replies.push(t) });
  const member = { guild: { ownerId: 'owner' }, id: 'u1', permissions: { has: () => false }, roles: { cache: new Map() }, displayName: 'Sam' };
  return { ctx, calls, replies, msg, member, config };
}

test('answers when mentioned or in an AI channel; ignores other chat and commands', async () => {
  const w = world({ channels: ['555'] });
  assert.equal(await w.ctx.onChatMessage(w.msg('just chatting'), null, w.member), false);
  assert.equal(await w.ctx.onChatMessage(w.msg('<@999> what is raid mode?'), null, w.member), true);
  assert.match(w.calls[0].at(-1).content, /<message from="Sam">what is raid mode\?<\/message>/);
  assert.equal(await w.ctx.onChatMessage(w.msg('hello bot', { user: 'u2', channelId: '555' }), null, w.member), true);
  assert.equal(await w.ctx.onChatMessage(w.msg('!rank', { user: 'u3', channelId: '555' }), null, w.member), false);
});

test('replies can never ping anyone or post invite links', async () => {
  const w = world();
  await w.ctx.onChatMessage(w.msg('<@999> hi'), null, w.member);
  assert.equal(w.replies[0], 'Hi there! @\u200beveryone @user see [invite link removed]');
  assert.equal(sanitizeReply('x'.repeat(5000)).length, 1800);
  assert.equal(sanitizeReply('   '), null);
});

test('per-user cooldown, daily cap, banned words, and off by default', async () => {
  const w = world();
  assert.equal(await w.ctx.onChatMessage(w.msg('<@999> one'), null, w.member), true);
  assert.equal(await w.ctx.onChatMessage(w.msg('<@999> two'), null, w.member), false, 'cooldown');
  assert.equal(await w.ctx.onChatMessage(w.msg('<@999> two', { user: 'u2' }), null, w.member), true, 'other users unaffected');
  assert.equal(await w.ctx.onChatMessage(w.msg('<@999> say badword', { user: 'u4' }), null, w.member), false, 'banned word never sent');
  w.config.aiChat.maxRepliesPerDay = 2;
  assert.equal(await w.ctx.onChatMessage(w.msg('<@999> three', { user: 'u5' }), null, w.member), false, 'daily cap');
  assert.equal(w.calls.length, 2);
  assert.equal(AICHAT_DEFAULTS.enabled, false);
  const off = world({ enabled: false });
  assert.equal(await off.ctx.onChatMessage(off.msg('<@999> hi'), null, off.member), false);
});

test('!aichat on refuses without an API key and explains the cost', async () => {
  const config = { prefix: '!', roles: { exempt: [] }, channels: {}, aiChat: { ...AICHAT_DEFAULTS } };
  const ctx = createContext({ client: { on() {}, user: { id: '9' }, guilds: new Map() }, config, dataDir: mkdtempSync(join(tmpdir(), 'modbot-ai-')) });
  ctx.settings = { set: () => assert.fail('must not turn on') };
  setupAiChat(ctx, { env: {} });
  const out = [];
  await ctx.commands.get('aichat').run({ guild: { id: 'g', channels: new Map() }, args: ['on'], message: { reply: async (t) => out.push(t) } });
  assert.match(out[0], /needs an API key[\s\S]*costs a little money/);
  await ctx.commands.get('aichat').run({ guild: { id: 'g', channels: new Map() }, args: [], message: { reply: async (t) => out.push(t) } });
  assert.match(out[1], /AI chat is \*\*off\*\* \(no API key set/);
});

test('providers: Anthropic Messages API and any OpenAI-compatible URL', async () => {
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return url.includes('anthropic')
      ? { ok: true, json: async () => ({ content: [{ type: 'text', text: 'claude says hi' }] }) }
      : { ok: true, json: async () => ({ choices: [{ message: { content: 'gpt says hi' } }] }) };
  };
  const a = createChatProvider({ provider: 'anthropic', model: 'm1', apiKey: 'k', fetchFn });
  assert.equal(await a([{ role: 'user', content: 'hi' }]), 'claude says hi');
  assert.equal(seen[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen[0].headers['x-api-key'], 'k');
  assert.ok(seen[0].body.system.includes('Outpost Head Bot'));
  const o = createChatProvider({ provider: 'openai', model: 'llama', baseUrl: 'https://openrouter.ai/api/v1/', apiKey: 'k2', fetchFn });
  assert.equal(await o([{ role: 'user', content: 'hi' }]), 'gpt says hi');
  assert.equal(seen[1].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(seen[1].headers.authorization, 'Bearer k2');
  assert.equal(seen[1].body.messages[0].role, 'system');
  assert.throws(() => createChatProvider({ provider: 'anthropic' }), /no API key/);
  assert.equal(chatKey('anthropic', { ANTHROPIC_API_KEY: 'x' }), 'x');
  assert.equal(chatKey('openai', { AI_CHAT_API_KEY: 'y', OPENAI_API_KEY: 'z' }), 'y');
});
