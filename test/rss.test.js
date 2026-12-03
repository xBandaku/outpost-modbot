import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { parseFeed, checkUrl, isPrivateAddress, fetchFeed, htmlToText } from '../src/rss.js';
import { setupRss, rssCard } from '../src/features/rss.js';

const rss = (items) => `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Patch Notes &amp; News</title><link>https://game.example/news</link>
${items.map((i) => `<item><title><![CDATA[${i.title}]]></title><link>https://game.example/n/${i.id}</link><guid isPermaLink="false">post-${i.id}</guid><pubDate>${new Date(Date.UTC(2026, 10, i.id)).toUTCString()}</pubDate><description>&lt;p&gt;Hello &lt;b&gt;world&lt;/b&gt; ${i.id}&lt;/p&gt;&lt;img src="https://game.example/${i.id}.png"&gt;</description></item>`).join('\n')}
</channel></rss>`;

test('parses RSS 2.0 and Atom: titles, links, ids, dates, plain-text summaries, images', () => {
  const f = parseFeed(rss([{ id: 2, title: 'Update 1.2 <out now>' }, { id: 1, title: 'Hello' }]));
  assert.equal(f.title, 'Patch Notes & News');
  assert.equal(f.items.length, 2);
  assert.deepEqual({ ...f.items[0], date: typeof f.items[0].date }, { id: 'post-2', title: 'Update 1.2 <out now>', link: 'https://game.example/n/2', date: 'number', summary: 'Hello world 2', image: 'https://game.example/2.png' });
  const atom = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><title>Dev blog</title><link rel="alternate" href="https://dev.example/"/><link rel="self" href="https://dev.example/atom"/>
    <entry><id>tag:dev,1</id><title type="html">A &amp;amp; B</title><link rel="alternate" href="https://dev.example/a-b"/><updated>2026-11-30T10:00:00Z</updated><summary>Short</summary><media:thumbnail url="https://dev.example/t.jpg"/></entry></feed>`);
  assert.equal(atom.title, 'Dev blog');
  assert.equal(atom.link, 'https://dev.example/');
  assert.equal(atom.items[0].link, 'https://dev.example/a-b');
  assert.equal(atom.items[0].title, 'A & B');
  assert.equal(atom.items[0].date, Date.parse('2026-11-30T10:00:00Z'));
  assert.equal(atom.items[0].image, 'https://dev.example/t.jpg');
  assert.throws(() => parseFeed('<html><body>not a feed</body></html>'), /isn't an RSS or Atom feed/);
  assert.equal(htmlToText('<script>x()</script><p>a&nbsp;b</p><p>c</p>'), 'a b\nc');
});

test('refuses links into the bot\'s own network (localhost, private ranges, the Outpost host)', async () => {
  const resolve = async (h) => ({ 'intranet.example': [{ address: '10.0.0.5' }], 'news.example': [{ address: '93.184.216.34' }], 'outpost.example': [{ address: '89.117.147.157' }] }[h] ?? []);
  assert.match(await checkUrl('http://127.0.0.1:8080/', { resolve }), /own network/);
  assert.match(await checkUrl('http://localhost/', { resolve }), /own network/);
  assert.match(await checkUrl('http://intranet.example/feed', { resolve }), /own network/);
  assert.match(await checkUrl('http://[::1]/', { resolve }), /own network/);
  assert.match(await checkUrl('https://outpost.example/x', { resolve, blockedAddresses: ['89.117.147.157'] }), /own network/);
  assert.match(await checkUrl('file:///etc/passwd', { resolve }), /http/);
  assert.match(await checkUrl('https://user:pw@news.example/', { resolve }), /password/);
  assert.equal(await checkUrl('https://news.example/rss', { resolve }), null);
  assert.ok(isPrivateAddress('172.20.1.1') && isPrivateAddress('100.64.0.1') && isPrivateAddress('::ffff:192.168.1.1') && !isPrivateAddress('8.8.8.8'));
});

test('a redirect to a private address is refused too', async () => {
  const fetchFn = async () => ({ status: 302, headers: new Headers({ location: 'http://10.0.0.1/admin' }) });
  const check = (u) => checkUrl(u, { resolve: async () => [{ address: '93.184.216.34' }] });
  await assert.rejects(fetchFeed('https://news.example/rss', { fetchFn, check }), /own network/);
});

async function feedServer() {
  const state = { items: [{ id: 1, title: 'First' }], requests: [] };
  const server = createServer((req, res) => {
    state.requests.push({ inm: req.headers['if-none-match'] ?? null, ims: req.headers['if-modified-since'] ?? null });
    const etag = `"v${state.items.length}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/rss+xml', etag, 'last-modified': 'Tue, 01 Dec 2026 12:00:00 GMT' });
    res.end(rss([...state.items].reverse()));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/feed.xml`, state, close: () => server.close() };
}

function world(dataDir = mkdtempSync(join(tmpdir(), 'modbot-rss-'))) {
  const sent = [];
  const channels = new Map([['111', { id: '111', name: 'news' }], ['222', { id: '222', name: 'general' }]]);
  channels.find = (fn) => [...channels.values()].find(fn); // like Fluxer's Collection
  const guild = { id: 'g1', name: 'Test', channels };
  const other = { id: 'g2', name: 'Other', channels: new Map([['x', { id: 'x' }]]) };
  const client = { on() {}, user: { id: 'bot' }, guilds: new Map([['g1', guild], ['g2', other]]), channels: { send: async (id, body) => { sent.push({ id, body }); return { id: 'm' }; } } };
  const config = { prefix: '!', roles: { exempt: [] }, channels: {}, rss: { maxFeeds: 2 } };
  const ctx = createContext({ client, config, dataDir });
  ctx.withGuild = (g, fn) => fn();
  setupRss(ctx, { check: async () => null });
  const run = async (args, g = guild) => {
    const out = [];
    await ctx.commands.get('rss').run({ guild: g, args, message: { channelId: '222', author: { id: 'admin' }, reply: async (t) => out.push(t) } });
    return out[0];
  };
  return { ctx, sent, run, dataDir, guild, other };
}

test('!rss add previews the latest post; polling uses ETag (304 when unchanged) and posts only new items, once', async (t) => {
  const srv = await feedServer();
  t.after(() => srv.close());
  const w = world();
  assert.equal(w.ctx.commands.get('rss').perm, PermissionFlags.ManageGuild, 'staff only');
  assert.match(await w.run(['add', srv.url, '<#111>']), /Feed #1 added: \*\*Patch Notes & News\*\* → <#111>/);
  assert.equal(w.sent.length, 1, 'preview of the latest item');
  assert.equal(w.sent[0].id, '111');

  assert.equal(await w.ctx.rss.pollAll(), 0);
  assert.equal(srv.state.requests.at(-1).inm, '"v1"', 'sent If-None-Match');
  assert.equal(srv.state.requests.at(-1).ims, 'Tue, 01 Dec 2026 12:00:00 GMT', 'sent If-Modified-Since');

  srv.state.items.push({ id: 2, title: 'Second' }, { id: 3, title: 'Third' });
  assert.equal(await w.ctx.rss.pollAll(), 2);
  assert.deepEqual(w.sent.slice(1).map((s) => s.body.embeds[0].toJSON().title), ['Second', 'Third'], 'oldest first');
  assert.equal(await w.ctx.rss.pollAll(), 0, 'nothing twice');

  const restarted = world(w.dataDir);
  srv.state.items.push({ id: 4, title: 'Fourth' });
  assert.equal(await restarted.ctx.rss.pollAll(), 1, 'restart keeps what was posted');
  assert.equal(restarted.sent[0].body.embeds[0].toJSON().title, 'Fourth');
});

test('!rss add accepts a plain-text #channel name, not just a mention', async (t) => {
  const srv = await feedServer();
  t.after(() => srv.close());
  const w = world();
  assert.match(await w.run(['add', srv.url, '#news', 'Patch', 'feed']), /Feed #1 added: \*\*Patch feed\*\* → <#111>/);
});

test('!rss list/remove are per server, with a per-server limit; bad feeds are explained', async (t) => {
  const srv = await feedServer();
  t.after(() => srv.close());
  const w = world();
  await w.run(['add', srv.url]);
  assert.match(await w.run(['add', srv.url]), /already posts in that channel/);
  await w.run(['add', srv.url, '<#111>']);
  assert.match(await w.run(['add', `${srv.url}?x`, '<#111>']), /limit is 2/);
  assert.match(await w.run(['list']), /Feeds \(2\/2\)[\s\S]*#1[\s\S]*#2/);
  assert.match(await w.run(['list'], w.other), /No feeds yet/);
  assert.match(await w.run(['remove', '1'], w.other), /No feed #1 in this server/);
  assert.match(await w.run(['remove', '#1']), /Removed feed #1/);
  assert.match(await w.run(['add', srv.url, '<#999>']), /isn't in this server/);
  const notFeed = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>hi</html>'); });
  await new Promise((r) => notFeed.listen(0, '127.0.0.1', r));
  t.after(() => notFeed.close());
  assert.match(await w.run(['add', `http://127.0.0.1:${notFeed.address().port}/`]), /isn't an RSS or Atom feed/);
});

test('feeds can be named (or renamed); Steam\'s "<id> RSS Feed" titles get the game name', async (t) => {
  const srv = await feedServer();
  t.after(() => srv.close());
  const w = world();
  assert.match(await w.run(['add', srv.url, '<#111>', 'Patch', 'notes']), /Feed #1 added: \*\*Patch notes\*\*/);
  assert.equal(w.sent[0].body.embeds[0].toJSON().author.name, '📰 Patch notes');
  assert.match(await w.run(['rename', '1', 'Game news']), /now called \*\*Game news\*\*/);
  assert.match(await w.run(['list']), /#1\*\* Game news/);
  assert.match(await w.run(['rename', '1']), /Usage/);
  const { steamFeedName } = await import('../src/features/rss.js');
  const fake = async () => ({ json: async () => ({ 1623730: { data: { name: 'Palworld' } } }) });
  assert.equal(await steamFeedName('https://store.steampowered.com/feeds/news/app/1623730/', '1623730 RSS Feed', fake), 'Palworld (Steam news)');
  assert.equal(await steamFeedName('https://example.com/feed', 'Blog', fake), null);
});

test('RSS card: linked title, feed name, short summary, image, footer', () => {
  const e = rssCard({ id: 3, title: 'Patch Notes', link: 'https://game.example' }, { title: 'Update', link: 'https://game.example/u', summary: 'x'.repeat(500), image: 'https://game.example/i.png', date: Date.UTC(2026, 10, 30) }).toJSON();
  assert.equal(e.url, 'https://game.example/u');
  assert.match(e.author.name, /Patch Notes/);
  assert.ok(e.description.length <= 350);
  assert.equal(e.image.url, 'https://game.example/i.png');
  assert.equal(e.footer.text, 'RSS feed #3');
});

test('Steam presets and !rss steam add patch-note feeds; !rss list links to the last post', async () => {
  const { STEAM_PRESETS, steamNewsUrl } = await import('../src/features/rss.js');
  const fetchFn = async (url) => {
    if (url.includes('/api/storesearch/')) return new Response(JSON.stringify({ items: [{ id: 3041230, name: 'Windrose', type: 'app' }] }));
    if (url.includes('/feeds/news/app/')) return new Response(rss([{ id: 7, title: 'Patch 1.7' }]), { headers: { etag: '"a"' } });
    return new Response('nope', { status: 404 });
  };
  const sent = [];
  const guild = { id: 'g1', channels: new Map([['333', { id: '333', name: 'patch-notes' }]]) };
  const client = { on() {}, guilds: new Map([['g1', guild]]), channels: { send: async (id, body) => { sent.push({ id, body }); return { id: `msg${sent.length}` }; } } };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: {}, rss: { maxFeeds: 3 } }, dataDir: mkdtempSync(join(tmpdir(), 'modbot-rss-')) });
  ctx.withGuild = (g, fn) => fn();
  setupRss(ctx, { fetchFn, check: async () => null });
  const run = async (args) => { const out = []; await ctx.commands.get('rss').run({ guild, args, message: { channelId: '333', author: { id: 'a' }, reply: async (t) => out.push(t) } }); return out[0]; };
  assert.match(await run(['presets']), /palworld.*Palworld[\s\S]*dune.*Dune: Awakening/);
  assert.equal(STEAM_PRESETS.ark.app, 2399830);
  assert.match(await run(['preset', 'palworld', 'dune', '<#333>']), /✅ #1 Palworld\n✅ #2 Dune: Awakening/);
  assert.equal(ctx.rss.store.data.feeds[1].url, steamNewsUrl(1623730));
  assert.equal(ctx.rss.store.data.feeds[1].name, 'Palworld (Steam news)');
  assert.match(await run(['steam', 'windrose']), /✅ #3 Windrose/);
  assert.match(await run(['preset', 'ark']), /⚠️ ARK: Survival Ascended: this server already has 3 feeds/);
  assert.match(await run(['preset', 'nope']), /Unknown preset: nope/);
  assert.match(await run(['list']), /#1\*\* Palworld \(Steam news\) → <#333> · \[last post\]\(https:\/\/outpost\.unknowngamer\.dev\/channels\/g1\/333\/msg1\)/);
  assert.equal(ctx.rss.historySince('g1', 0).length, 3);
});

test('an empty polling round does not block feeds added later', async (t) => {
  const srv = await feedServer();
  t.after(() => srv.close());
  const w = world();
  assert.equal(await w.ctx.rss.pollAll(), 0);
  await w.run(['add', srv.url, '<#111>']);
  srv.state.items.push({ id: 2, title: 'Next update' });
  assert.equal(await w.ctx.rss.pollAll(), 1);
  assert.equal(w.sent.at(-1).body.embeds[0].toJSON().title, 'Next update');
});

test('failed RSS delivery survives restart and an item leaving the feed', async (t) => {
  const srv = await feedServer();
  t.after(() => srv.close());
  const w = world();
  await w.run(['add', srv.url, '<#111>']);
  srv.state.items.push({ id: 2, title: 'Undelivered' });
  w.ctx.client.channels.send = async () => { throw new Error('unavailable'); };
  assert.equal(await w.ctx.rss.pollAll(), 0);
  srv.state.items.pop();
  const restarted = world(w.dataDir);
  assert.equal(await restarted.ctx.rss.pollAll(), 1);
  assert.equal(restarted.sent[0].body.embeds[0].toJSON().title, 'Undelivered');
  assert.equal(await restarted.ctx.rss.pollAll(), 0);
});

test('simultaneous adds store a single subscription and post each update once', async (t) => {
  const srv = await feedServer();
  t.after(() => srv.close());
  const w = world();
  const add = () => w.run(['add', srv.url, '<#111>']);
  const replies = await Promise.all([add(), add()]);
  assert.ok(replies.some((text) => text.includes('already posts')));
  assert.equal(w.ctx.rss.feedsOf(w.guild.id).length, 1);
  srv.state.items.push({ id: 2, title: 'Update' });
  assert.equal(await w.ctx.rss.pollAll(), 1);
  assert.equal(w.sent.length, 2);
});

test('a background poll shares an in-flight preview delivery', async (t) => {
  const srv = await feedServer();
  t.after(() => srv.close());
  const w = world();
  const send = w.ctx.client.channels.send;
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  w.ctx.client.channels.send = async (...args) => {
    started.resolve();
    await release.promise;
    return send(...args);
  };
  const adding = w.run(['add', srv.url, '<#111>']);
  await started.promise;
  const checking = w.ctx.rss.pollAll();
  release.resolve();
  await Promise.all([adding, checking]);
  assert.equal(w.sent.length, 1);
});
