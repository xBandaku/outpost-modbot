import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { setupReport } from '../src/features/report.js';

function world() {
  const logs = [];
  const dms = [];
  const channelMsgs = [];
  const attached = [];
  const automod = { id: 'am', name: 'automod-log' };
  const guild = {
    id: 'g', name: 'Test Server',
    channels: { find: (fn) => [automod].find(fn) },
    members: { get: () => null, resolve: async (id) => ({ id, user: { username: `user${id}` } }) },
  };
  const client = {
    on: () => {}, user: { id: 'bot' }, guilds: new Map([['g', guild]]),
    channels: {
      send: async (id, p) => {
        if (id === 'am') logs.push(p.embeds[0].data ?? p.embeds[0]);
        else channelMsgs.push(p);
        return { id: `log${logs.length}`, react: async () => {} };
      },
      fetchMessage: async (ch, id) => ({ id, channelId: ch, content: 'fetched via reference', author: { id: '555' } }),
    },
  };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: { automodLog: 'automod-log' } }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-')) });
  ctx.attachActions = async (msg, info) => attached.push(info);
  setupReport(ctx);
  let deleted = 0;
  const report = (args, extra = {}, reporterId = '10000') => ctx.commands.get('report').run({
    guild, args, moderator: { id: reporterId },
    message: { id: `cmd${Math.random()}`, channelId: 'hangout', mentions: [], author: { send: async (t) => dms.push(t) }, delete: async () => { deleted++; }, ...extra },
  });
  return { report, logs, dms, attached, channelMsgs, deletedCount: () => deleted };
}

test('report: replying to a message sends it to staff with a jump link and actions', async () => {
  const w = world();
  await w.report(['scam', 'link'], { referencedMessage: { id: 'm9', channelId: 'hangout', content: 'free nitro here', author: { id: '555' } } });
  assert.equal(w.deletedCount(), 1, 'the !report message is removed');
  assert.equal(w.logs.length, 1);
  assert.match(w.logs[0].description, /<@555> was reported/);
  assert.match(w.logs[0].description, /Jump to message/);
  assert.match(w.logs[0].description, /free nitro here/);
  assert.match(w.logs[0].description, /scam link/);
  assert.deepEqual(w.attached[0], { guildId: 'g', targetId: '555', channelId: 'hangout', messageId: 'm9' });
  assert.match(w.dms[0], /report was sent/);
});

test('report: works with only a messageReference (message not cached)', async () => {
  const w = world();
  await w.report(['spam'], { messageReference: { channelId: 'hangout', messageId: 'm7' } });
  assert.match(w.logs[0].description, /fetched via reference/);
});

test('report: @user form reports a member without a message', async () => {
  const w = world();
  await w.report(['<@77777>', 'harassing', 'people', 'in', 'DMs']);
  assert.match(w.logs[0].description, /<@77777> was reported/);
  assert.match(w.logs[0].description, /harassing people in DMs/);
  assert.equal(w.attached[0].messageId, undefined, 'no delete control without a message');
});

test('report: no target, self-reports and spam are refused', async () => {
  const w = world();
  await w.report(['just', 'words']);
  assert.match(w.dms.at(-1), /reply/);
  await w.report(['<@10000>', 'me']);
  assert.match(w.dms.at(-1), /yourself/);
  await w.report(['<@77777>', 'one']);
  await w.report(['<@77778>', 'two']);
  assert.match(w.dms.at(-1), /Please wait/);
  assert.equal(w.logs.length, 1);
});

test('report: if DMs are closed, a short notice is posted in the channel instead', async () => {
  const w = world();
  await w.report(['<@77777>', 'x'], { author: { send: async () => { throw new Error('DMs closed'); } } });
  assert.match(w.channelMsgs[0], /<@10000> .*report was sent/);
});
