import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlags } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { parseEpic, parseGamerPower, parseSteam, parseGog, mergeOffers, fetchFreeGames, gamerPowerStore, decode, EPIC_URL, GAMERPOWER_URL } from '../src/freegames.js';
import { setupFreeGames, freeGameCard } from '../src/features/freegames.js';

const fixture = (f) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'));
const NOW = Date.parse('2026-12-01T15:00:00Z'); // when the fixtures were captured

beforeEach(({ mock }) => {
  mock.method(Date, 'now', () => NOW);
});

test('Epic: only games whose promotion makes them free right now; always-free games and 20% sales are skipped', () => {
  const offers = parseEpic(fixture('epic-freegames.json'), NOW);
  assert.deepEqual(offers.map((o) => o.title), ['Bread and Fred']);
  const [bf] = offers;
  assert.equal(bf.worth, '$14.99');
  assert.equal(bf.endsAt, Date.parse('2026-12-03T16:00:00.000Z'));
  assert.equal(bf.url, 'https://store.epicgames.com/p/bread-and-fred-1db362');
  assert.ok(bf.image?.startsWith('https://'));
  assert.equal(parseEpic(fixture('epic-freegames.json'), Date.parse('2026-12-04T00:00:00Z')).length, 0, 'ended');
});

test('GamerPower: store from platforms/title, titles cleaned, mobile/VR left out, "witch" is not itch.io', () => {
  const offers = parseGamerPower(fixture('gamerpower.json'), NOW);
  const by = Object.fromEntries(offers.map((o) => [o.title, o]));
  assert.equal(by['Bread and Fred'].storeId, 'epic');
  assert.equal(by['Dwarven Realms'].storeId, 'steam');
  assert.equal(by['Dwarven Realms'].worth, '$9.99');
  assert.equal(by['Dwarven Realms'].endsAt, null);
  assert.equal(by['My Darkest Witch'].storeId, 'indiegala');
  assert.equal(by['OUTBREAK BREAKER'].storeId, 'itch');
  assert.equal(by.GigaBash.store, 'Stove');
  assert.ok(!by['A Tiny Sticker Tale'], 'mobile only');
  assert.ok(!by['Sharknado VR'], 'VR only');
  assert.ok(!offers.some((o) => /\/n-a$/.test(o.url)), 'broken "n-a" claim links fall back to the giveaway page');
  assert.equal(gamerPowerStore({ platforms: 'PC, GOG', title: 'X (GOG) Giveaway' }), 'gog');
});

test('Steam and GOG parsers read 100%-off rows / zero-price discounted products', () => {
  const html = `<!-- List Items -->
<a href="https://store.steampowered.com/app/123/Cool_Game/?snr=1_7_7_2300_150_1" data-ds-appid="123" class="search_result_row">
<span class="title">Cool &amp; Game</span><div class="discount_pct">-100%</div><div class="discount_original_price">$19.99</div><div class="discount_final_price">Free</div></a>
<a href="https://store.steampowered.com/app/9/Half/?snr=x" data-ds-appid="9" class="search_result_row"><span class="title">Half Off</span><div class="discount_pct">-50%</div></a>`;
  const steam = parseSteam({ results_html: html });
  assert.deepEqual(steam.map((o) => [o.title, o.worth, o.url]), [['Cool & Game', '$19.99', 'https://store.steampowered.com/app/123/Cool_Game/']]);
  const gog = parseGog({ products: [
    { id: '1', title: 'Free One', slug: 'free-one', price: { final: '$0.00', base: '$9.99', finalMoney: { amount: '0.00' } }, storeLink: 'https://www.gog.com/en/game/free_one' },
    { id: '2', title: 'Always Free', price: { final: '$0.00', base: '$0.00', finalMoney: { amount: '0.00' } } },
  ] });
  assert.deepEqual(gog.map((o) => o.title), ['Free One']);
});

test('the same game from Epic and GamerPower becomes one alert that remembers both IDs', () => {
  const merged = mergeOffers([parseEpic(fixture('epic-freegames.json'), NOW), parseGamerPower(fixture('gamerpower.json'), NOW)]);
  const bf = merged.filter((o) => o.title === 'Bread and Fred');
  assert.equal(bf.length, 1);
  assert.equal(bf[0].source, 'Epic', "the store's own data wins");
  assert.equal(bf[0].aliases.length, 2);
});

test('one source failing does not stop the others', async () => {
  const fetchFn = async (url) => {
    if (url === EPIC_URL) return { ok: true, json: async () => fixture('epic-freegames.json') };
    if (url === GAMERPOWER_URL) return { ok: false, status: 503 };
    throw new Error('network down');
  };
  const { offers, errors } = await fetchFreeGames({ fetchFn, now: NOW });
  assert.deepEqual(offers.map((o) => o.title), ['Bread and Fred']);
  assert.equal(errors.gamerpower, 'HTTP 503');
  assert.equal(errors.gog, 'network down');
});

test('card shows store, original price, end date and claim link', () => {
  const [bf] = parseEpic(fixture('epic-freegames.json'), NOW);
  const e = freeGameCard(bf).toJSON();
  assert.match(e.title, /Bread and Fred is free on Epic Games Store/);
  assert.equal(e.url, bf.url);
  const f = Object.fromEntries(e.fields.map((x) => [x.name, x.value]));
  assert.equal(f.Store, 'Epic Games Store');
  assert.match(f.Normally, /~~\$14\.99~~ → \*\*Free\*\*/);
  assert.match(f['Free until'], /<t:\d+:f> \(<t:\d+:R>\)/);
  assert.match(f.Claim, /\]\(https:\/\/store\.epicgames\.com\/p\/bread-and-fred-1db362\)/);
  assert.ok(e.image?.url);
});

function world({ dataDir = mkdtempSync(join(tmpdir(), 'modbot-fg-')), channels = ['free-games'], feeds } = {}) {
  const sent = [];
  const handlers = new Map();
  const mkGuild = (id) => ({
    id, name: `Server ${id}`,
    channels: { find: (fn) => channels.map((n) => ({ id: `${id}-${n}`, name: n })).find(fn) },
    roles: { find: (fn) => roles.find(fn) },
    createRole: async ({ name }) => { const r = { id: `role-${roles.length}`, name }; roles.push(r); return r; },
    members: { resolve: async (uid) => members[uid] },
  });
  const roles = [];
  const members = {};
  const guilds = new Map([['g1', mkGuild('g1')], ['g2', mkGuild('g2')]]);
  const client = { on: (e, fn) => handlers.set(`${e}${handlers.has(e) ? '+' : ''}`, fn), user: { id: 'bot' }, guilds, channels: { send: async (id, body) => { sent.push({ id, body }); return { id: `m${sent.length}`, react: async () => {} }; } } };
  const overrides = {};
  const config = { prefix: '!', roles: { exempt: [] }, channels: {}, freeGames: { stores: ['epic', 'steam'], maxPerCheck: 5 } };
  const ctx = createContext({ client, config, dataDir });
  ctx.withGuild = (g, fn) => fn();
  ctx.settings = { set: (gid, path, v) => { overrides[path] = v; const k = path.split('.')[1]; config.freeGames[k] = v; } };
  const fetchFn = async (url) => {
    const data = feeds?.[url] ?? (url === EPIC_URL ? fixture('epic-freegames.json') : url === GAMERPOWER_URL ? fixture('gamerpower.json') : { products: [], results_html: '' });
    return { ok: true, json: async () => data };
  };
  setupFreeGames(ctx, { fetchFn });
  const run = async (args, { staff = true, guildId = 'g1' } = {}) => {
    const out = [];
    await ctx.commands.get('freegames').run({ guild: guilds.get(guildId), args, moderator: { permissions: { has: (p) => staff && p === PermissionFlags.ManageGuild } }, message: { reply: async (t) => out.push(t) } });
    return out[0];
  };
  return { ctx, sent, dataDir, run, overrides, handlers, roles, members, config };
}

test('each server gets each free game once, only for the stores it follows, and it survives a restart', async () => {
  const w = world();
  const n = await w.ctx.freeGames.check();
  // Epic: Bread and Fred (Epic + GamerPower merged), Contractor (GamerPower/Epic); Steam: Dwarven Realms.
  const all = w.sent.filter((s) => s.id === 'g1-free-games').map((s) => s.body.embeds[0].toJSON().title);
  const titles = all.filter((t) => / is free on /.test(t));
  assert.equal(titles.length, 3, titles.join(' | '));
  assert.deepEqual(all.filter((t) => /^🔜/.test(t)), ['🔜 Free next on Epic: Strange Antiquities'], 'upcoming Epic preview, once');
  assert.ok(titles.every((t) => /Epic Games Store|Steam/.test(t)));
  assert.equal(n, 6, 'both servers');
  assert.equal(await w.ctx.freeGames.check(), 0, 'nothing twice');
  const again = world({ dataDir: w.dataDir });
  assert.equal(await again.ctx.freeGames.check(), 0, 'restart remembers what was posted');
});

test('no #free-games channel = no posts; maxPerCheck spreads a backlog over several checks', async () => {
  const none = world({ channels: ['general'] });
  assert.equal(await none.ctx.freeGames.check(), 0);
  const w = world();
  w.ctx.config.freeGames.maxPerCheck = 1;
  w.ctx.config.freeGames.stores = ['all'];
  assert.equal(await w.ctx.freeGames.check(), 2, 'one per server');
  assert.equal(await w.ctx.freeGames.check(), 2);
});

test('!freegames lists current offers; check and stores are staff-only; stores validates names', async () => {
  const w = world();
  assert.match(await w.run([]), /Free to keep right now:[\s\S]*Bread and Fred[\s\S]*Dwarven Realms/);
  assert.match(await w.run(['check'], { staff: false }), /Manage Server/);
  assert.match(await w.run(['check']), /Posted 3 new free games/);
  assert.match(await w.run(['check']), /Nothing new/);
  assert.match(await w.run(['stores', 'epic', 'origin']), /Unknown store: origin/);
  assert.match(await w.run(['stores', 'gog', 'epic']), /now cover: \*\*gog, epic\*\*/);
  assert.deepEqual(w.overrides['freeGames.stores'], ['gog', 'epic']);
});

test('!freegames roles creates a ping role per store, the menu toggles them, and alerts ping the store role', async () => {
  const w = world();
  assert.match(await w.run(['roles']), /Role menu posted for 2 stores\. Created: ⚫ Epic Games Store freebies, 🔵 Steam freebies/);
  assert.deepEqual(w.overrides['freeGames.storeRoles'], { epic: '⚫ Epic Games Store freebies', steam: '🔵 Steam freebies' });
  const menu = w.sent.at(-1);
  assert.match(menu.body.embeds[0].toJSON().title, /Get pinged for free games/);
  const added = [];
  const removed = [];
  w.members.u1 = { user: { bot: false }, roles: { has: (id) => added.includes(id) && !removed.includes(id), add: async (id) => added.push(id), remove: async (id) => removed.push(id) } };
  const panelId = w.ctx.freeGames.store.data.rolePanels[0].messageId;
  await w.handlers.get('messageReactionAdd')({ messageId: panelId, userId: 'u1', emoji: { name: '🔵' } });
  assert.deepEqual(added, ['role-1']);
  await w.handlers.get('messageReactionRemove')({ messageId: panelId, userId: 'u1', emoji: { name: '🔵' } });
  assert.deepEqual(removed, ['role-1']);
  w.sent.length = 0;
  await w.ctx.freeGames.check();
  const steamPost = w.sent.find((s) => s.id === 'g1-free-games' && /Dwarven Realms/.test(s.body.embeds[0].toJSON().title));
  assert.equal(steamPost.body.content, '<@&role-1>');
  assert.match(await w.run(['roles'], { staff: false }), /Manage Server/);
});

test('!freegames upcoming previews Epic; the list links to where each game was posted', async () => {
  const w = world();
  assert.match(await w.run(['upcoming']), /Free next on Epic:[\s\S]*Strange Antiquities[\s\S]*normally \$17\.99/);
  await w.ctx.freeGames.check();
  const list = await w.run([]);
  assert.match(list, /Bread and Fred[^\n]*· \[post\]\(https:\/\/outpost\.unknowngamer\.dev\/channels\/g1\/g1-free-games\/m\d+\)/);
  assert.match(list, /🔜 Next on Epic: \*\*Strange Antiquities\*\*/);
  const since = w.ctx.freeGames.historySince('g1', 0);
  assert.equal(since.filter((h) => !h.upcoming).length, 3);
  assert.equal(since.filter((h) => h.upcoming).length, 1);
});

test('decode turns HTML entities into text', () => {
  assert.equal(decode('Requires 10&nbsp;ARP &amp; a key &#39;now&#x27; &#8212; ok'), "Requires 10 ARP & a key 'now' — ok");
  assert.equal(decode('&amp;nbsp;'), '&nbsp;');
});
