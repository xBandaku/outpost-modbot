import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../src/context.js';
import { setupDigest } from '../src/features/digest.js';

const SUNDAY_7PM = new Date(2026, 11, 6, 19, 0).getTime();

function world({ games = [], posts = [], upcoming = [], config: extra = {} } = {}) {
  const sent = [];
  const guild = { id: 'g', name: 'Example', channels: { find: (fn) => [{ id: 'fg', name: 'free-games' }].find(fn) } };
  const client = { on() {}, guilds: new Map([['g', guild]]), channels: { send: async (id, body) => { sent.push({ id, body }); return { id: 'x' }; } } };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: {}, freeGames: { channel: 'free-games' }, ...extra }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-dg-')) });
  ctx.withGuild = (g, fn) => fn();
  ctx.freeGames = { historySince: () => games, latest: { upcoming } };
  ctx.rss = { historySince: () => posts };
  setupDigest(ctx, { now: () => SUNDAY_7PM });
  return { ctx, sent, guild };
}

test('weekly digest: free games and feed posts with jump links, Epic preview, once a week', async () => {
  const w = world({
    games: [{ title: 'Bread and Fred', url: 'https://e/bf', store: 'Epic Games Store', worth: '$14.99', endsAt: SUNDAY_7PM + 864e5, channelId: 'fg', messageId: 'm1' }],
    posts: [{ feedName: 'Palworld (Steam news)', title: 'Patch 0.7', link: 'https://s/p', channelId: 'news', messageId: 'm2' }],
    upcoming: [{ title: 'Strange Antiquities', url: 'https://e/sa', startsAt: SUNDAY_7PM + 2 * 864e5 }],
  });
  assert.equal(await w.ctx.digest.tick(SUNDAY_7PM - 2 * 3600e3), 0, 'before 18:00');
  assert.equal(await w.ctx.digest.tick(SUNDAY_7PM - 864e5), 0, 'not Sunday');
  assert.equal(await w.ctx.digest.tick(SUNDAY_7PM), 1);
  const e = w.sent[0].body.embeds[0].toJSON();
  assert.equal(w.sent[0].id, 'fg');
  assert.match(e.title, /Weekly digest for Example/);
  assert.match(e.description, /\[Bread and Fred\]\(https:\/\/e\/bf\) on Epic Games Store \(~~\$14\.99~~\)[^\n]*· \[post ↗\]\(https:\/\/outpost\.unknowngamer\.dev\/channels\/g\/fg\/m1\)/);
  assert.match(e.description, /Next on Epic[\s\S]*Strange Antiquities/);
  assert.match(e.description, /Palworld \(Steam news\): \[Patch 0\.7\]\(https:\/\/s\/p\) · \[post ↗\]/);
  assert.equal(await w.ctx.digest.tick(SUNDAY_7PM + 3600e3), 0, 'only once that week');
});

test('empty weeks are skipped; turning it off stops it; !digest previews', async () => {
  const w = world();
  assert.equal(await w.ctx.digest.tick(SUNDAY_7PM), 0);
  const off = world({ games: [{ title: 'X', url: 'u', store: 'Steam' }], config: { digest: { enabled: false } } });
  assert.equal(await off.ctx.digest.tick(SUNDAY_7PM), 0);
  const out = [];
  await off.ctx.commands.get('digest').run({ guild: off.guild, args: [], message: { reply: async (t) => out.push(t) } });
  assert.match(out[0].content, /Preview\. It posts every \*\*Sunday after 18:00\*\* in #free-games \(currently off\)/);
});
