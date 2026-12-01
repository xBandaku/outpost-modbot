import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LinkScanner, extractHosts, keepListFresh } from '../src/links.js';
import { checkMessage } from '../src/automod.js';

const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const scanner = () => {
  const s = new LinkScanner({ allowed: config.automod.linkScan.allowedDomains, blocked: ['my-own-scam.net'] });
  s.setList(['steamcommunnity-gift.ru', 'free-nitro.xyz']);
  return s;
};
const silent = { log: () => {}, warn: () => {} };

test('extractHosts finds links with and without https, ignores plain words', () => {
  assert.deepEqual(extractHosts('see https://www.Example.com/a and dlscord.gift/x, also e.g. not.a link'), ['example.com', 'dlscord.gift']);
  assert.deepEqual(extractHosts('no links here, version 1.2.3'), []);
});

test('known scam domains are caught, including subdomains and your own list', () => {
  const s = scanner();
  assert.match(s.scan('FREE https://free-nitro.xyz/claim').why, /known scam/);
  assert.match(s.scan('https://login.steamcommunnity-gift.ru').why, /known scam/);
  assert.match(s.scan('http://my-own-scam.net').why, /known scam/);
});

test('lookalikes, punycode and IP links are caught with no list at all', () => {
  const s = new LinkScanner();
  assert.match(s.scan('https://dlscord.com/nitro').why, /pretends to be discord.com/);
  assert.match(s.scan('https://steamcommunlty.com/tradeoffer').why, /steamcommunity/);
  assert.match(s.scan('https://discord-nitro-gift.com').why, /bait word/);
  assert.match(s.scan('https://xn--dscord-4ta.com').why, /punycode/);
  assert.match(s.scan('http://45.12.9.200/login').why, /IP address/);
});

test('real sites are never flagged', () => {
  const s = scanner();
  for (const ok of [
    'https://discord.com/channels/1/2', 'https://cdn.discordapp.com/x.png', 'https://steamcommunity.com/id/me',
    'https://store.steampowered.com/app/1', 'https://outpost.unknowngamer.dev/invite/abc', 'https://youtube.com/watch?v=x',
    'https://discordbotlist.com/bots', 'https://github.com/discord/discord-api-docs', 'https://www.discords.com/servers',
  ]) assert.equal(s.scan(ok), null, ok);
});

test('automod: a scam link is its own rule, checked before invites, and times out by default', () => {
  const hit = checkMessage({ content: 'gift for you https://dlscord.gift/abc', author: { id: 'u' }, mentions: [] }, config.automod, null, new LinkScanner());
  assert.equal(hit.rule, 'Scam link');
  assert.equal(hit.timeout, true);
  assert.match(hit.detail, /dlscord\.gift/);
  assert.equal(checkMessage({ content: 'https://discord.com/x', author: { id: 'u' }, mentions: [] }, config.automod, null, new LinkScanner()), null);
});

test('keepListFresh: loads the list, caches it, and keeps the cache when the download fails', async () => {
  const cachePath = join(mkdtempSync(join(tmpdir(), 'modbot-')), 'scam-domains.json');
  const domains = Array.from({ length: 150 }, (_, i) => `scam${i}.example`);
  const s1 = new LinkScanner();
  const t1 = await keepListFresh(s1, { url: 'x', cachePath, log: silent, fetchImpl: async () => ({ ok: true, json: async () => ({ domains }) }) });
  clearInterval(t1);
  assert.equal(s1.list.size, 150);

  // Stale cache + broken download: the cached list stays in use.
  writeFileSync(cachePath, JSON.stringify({ fetchedAt: 0, domains }));
  const s2 = new LinkScanner();
  const t2 = await keepListFresh(s2, { url: 'x', cachePath, log: silent, fetchImpl: async () => { throw new Error('offline'); } });
  clearInterval(t2);
  assert.equal(s2.list.size, 150);
  assert.ok(s2.scan('https://scam7.example/x'));

  // A suspiciously tiny list is rejected rather than wiping protection.
  const s3 = new LinkScanner();
  const t3 = await keepListFresh(s3, { url: 'x', cachePath, log: silent, fetchImpl: async () => ({ ok: true, json: async () => ({ domains: ['a.com'] }) }) });
  clearInterval(t3);
  assert.equal(s3.list.size, 150);
});
