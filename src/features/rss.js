// RSS feeds: staff subscribe a channel to a feed (!rss add), new posts show up there as cards.
// Polling uses ETag / If-Modified-Since so unchanged feeds are a cheap 304. Each feed remembers the
// IDs it has posted (data/rss.json), so restarts and edited feeds don't repeat items.
import { join } from 'node:path';
import { lookup } from 'node:dns/promises';
import { EmbedBuilder } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';
import { fetchFeed, parseFeed, checkUrl } from '../rss.js';

export const RSS_DEFAULTS = { enabled: true, maxFeeds: 10, pollMinutes: 15, maxPostsPerPoll: 5 };
const SEEN_CAP = 300;
const HISTORY_KEEP = 500;

/** Steam news presets for the games this community plays. `!rss steam <name>` finds any other game. */
export const STEAM_PRESETS = {
  palworld: { app: 1623730, name: 'Palworld' },
  ark: { app: 2399830, name: 'ARK: Survival Ascended' },
  arkse: { app: 346110, name: 'ARK: Survival Evolved' },
  dune: { app: 1172710, name: 'Dune: Awakening' },
  oncehuman: { app: 2139460, name: 'Once Human' },
  windrose: { app: 3041230, name: 'Windrose' },
};
export const steamNewsUrl = (app) => `https://store.steampowered.com/feeds/news/app/${app}/`;

/** Finds a game's Steam app ID by name with Steam's public store search (free, no key). */
export async function findSteamApp(term, fetchFn = fetch) {
  const res = await fetchFn(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&cc=us&l=english`, { signal: AbortSignal.timeout(10000) });
  const items = (await res.json())?.items ?? [];
  const exact = items.find((i) => i.name?.toLowerCase() === term.toLowerCase());
  const pick = exact ?? items.find((i) => i.type === 'app') ?? items[0];
  return pick ? { app: pick.id, name: pick.name } : null;
}

/** Steam's feeds are titled "1623730 RSS Feed"; look up the game's name instead (free, no key). */
export async function steamFeedName(url, title, fetchFn = fetch) {
  const app = /store\.steampowered\.com\/feeds\/news\/app\/(\d+)/.exec(url)?.[1];
  if (!app || (title && !/^\d+ RSS Feed$/i.test(title))) return null;
  try {
    const res = await fetchFn(`https://store.steampowered.com/api/appdetails?appids=${app}&filters=basic`, { signal: AbortSignal.timeout(10000) });
    const name = (await res.json())?.[app]?.data?.name;
    return name ? `${name} (Steam news)` : null;
  } catch { return null; }
}

/** An absolute http(s) link, resolving relative ones ("/blog/post") against `base`; null if it can't be one. */
function absoluteLink(link, base) {
  if (!link) return null;
  try {
    const u = new URL(link, base);
    return /^https?:$/.test(u.protocol) ? u.href : null;
  } catch { return null; }
}

export function rssCard(feed, item) {
  const e = new EmbedBuilder().setTitle(item.title.slice(0, 256)).setColor(0xf26522);
  // Embeds reject relative or odd links, which would stop the feed posting at that item.
  const site = absoluteLink(feed.link, feed.url);
  const link = absoluteLink(item.link, site ?? feed.url);
  if (link) e.setURL(link);
  const name = feed.name ?? feed.title;
  if (name) e.setAuthor({ name: `📰 ${name}`.slice(0, 256), url: site ?? undefined });
  if (item.summary) e.setDescription(item.summary.length > 350 ? `${item.summary.slice(0, 347).trimEnd()}…` : item.summary);
  if (item.image) e.setImage(item.image);
  if (item.date) e.setTimestamp(new Date(item.date));
  e.setFooter({ text: `RSS feed #${feed.id}` });
  return e;
}

export function setupRss(ctx, { fetchFn, check } = {}) {
  const { client, config, PermissionFlags: P } = ctx;
  const store = new JsonFile(join(ctx.dataDir, 'rss.json'), { next: 1, feeds: {} });
  store.data.history ??= []; // [{ guildId, feedId, feedName, title, link, at, channelId, messageId }]
  const opts = ctx.live(() => ({ ...RSS_DEFAULTS, ...(config.rss ?? {}) }));
  const ownHost = (() => { try { return new URL(ctx.appUrl).hostname; } catch { return null; } })();
  let ownAddresses = null;
  const urlCheck = check ?? (async (url) => {
    ownAddresses ??= ownHost ? (await lookup(ownHost, { all: true }).catch(() => [])).map((a) => a.address) : [];
    return checkUrl(url, { blockedHosts: [ownHost, ...(config.rss?.blockedHosts ?? [])].filter(Boolean), blockedAddresses: ownAddresses });
  });
  const get = (url, feed = {}) => fetchFeed(url, { etag: feed.etag, lastModified: feed.lastModified, fetchFn: fetchFn ?? ctx.fetch ?? fetch, check: urlCheck });
  const feedsOf = (guildId) => Object.values(store.data.feeds).filter((f) => f.guildId === guildId);
  async function inspectFeed(url) {
    const result = await get(url);
    return { result, parsed: parseFeed(result.body) };
  }

  async function post(feed, items) {
    for (const item of items) {
      const sent = await client.channels.send(feed.channelId, { embeds: [rssCard(feed, item)] });
      store.data.history.push({ guildId: feed.guildId, feedId: feed.id, feedName: feed.name ?? feed.title ?? null, title: item.title, link: item.link, at: Date.now(), channelId: feed.channelId, messageId: sent?.id ?? null });
      if (store.data.history.length > HISTORY_KEEP) store.data.history.splice(0, store.data.history.length - HISTORY_KEEP);
      feed.lastPost = { channelId: feed.channelId, messageId: sent?.id ?? null, title: item.title, at: Date.now() };
    }
  }

  function checkSubscription(guildId, channelId, url) {
    const mine = feedsOf(guildId);
    if (mine.length >= opts.maxFeeds) throw new Error(`this server already has ${mine.length} feeds (the limit is ${opts.maxFeeds})`);
    if (mine.some((f) => f.url === url && f.channelId === channelId)) throw new Error('that feed already posts in that channel');
  }

  /** Validates and saves a new feed, posting its newest item as a preview. Throws a readable Error. */
  async function addFeed(guild, { url, channelId, name = null, by = null }) {
    const channel = guild.channels.get?.(channelId);
    if (!channel) throw new Error("that channel isn't in this server");
    checkSubscription(guild.id, channelId, url);
    const { result: res, parsed } = await inspectFeed(url);
    const feedUrl = res.url ?? url;
    const feedName = name ?? await steamFeedName(feedUrl, parsed.title, fetchFn ?? ctx.fetch ?? fetch);
    // Other additions may have completed while inspecting the feed or looking up its name.
    checkSubscription(guild.id, channelId, feedUrl);
    const id = store.data.next++;
    const feed = {
      id, guildId: guild.id, channelId, url: feedUrl, title: parsed.title, link: parsed.link, etag: res.etag ?? null,
      name: feedName,
      lastModified: res.lastModified ?? null, seen: parsed.items.map((i) => i.id).slice(0, Math.max(SEEN_CAP, parsed.items.length)), addedBy: by,
      addedAt: Date.now(), failures: 0, lastError: null, lastOk: Date.now(),
    };
    store.data.feeds[id] = feed;
    const latest = parsed.items[0];
    if (latest) {
      feed.pending = [latest];
      store.save();
      await poll(feed);
    }
    store.save();
    return { feed, latest };
  }
  function removeFeed(guildId, id) {
    const feed = store.data.feeds[id];
    if (!feed || feed.guildId !== guildId) return null;
    delete store.data.feeds[id];
    store.save();
    return feed;
  }

  /** Checks one feed; posts new items oldest first. Returns how many were posted. */
  // One poll per feed at a time: "!rss check" during a background poll joins it instead of posting the same items twice.
  const polling = new Map(); // feed id -> running poll
  function poll(feed) {
    if (!polling.has(feed.id)) polling.set(feed.id, pollNow(feed).finally(() => polling.delete(feed.id)));
    return polling.get(feed.id);
  }
  async function deliverPending(feed) {
    let posted = 0;
    while (feed.pending.length) {
      try {
        await post(feed, [feed.pending[0]]);
      } catch (err) {
        feed.lastError = `can't post in the channel: ${err.message}`;
        store.save();
        break;
      }
      feed.pending.shift();
      feed.lastError = null;
      posted++;
      store.save();
    }
    return posted;
  }
  async function pollNow(feed) {
    if (feed.pending?.length) return deliverPending(feed);
    let res;
    try {
      res = await get(feed.url, feed);
    } catch (err) {
      feed.failures = (feed.failures ?? 0) + 1;
      feed.lastError = err.message;
      store.save();
      return 0;
    }
    feed.lastOk = Date.now();
    feed.failures = 0;
    feed.lastError = null;
    if (res.status === 304) { store.save(); return 0; }
    feed.etag = res.etag ?? null;
    feed.lastModified = res.lastModified ?? null;
    let parsed;
    try { parsed = parseFeed(res.body); } catch (err) { feed.lastError = err.message; store.save(); return 0; }
    feed.title = parsed.title ?? feed.title;
    feed.link = parsed.link ?? feed.link;
    const seen = new Set(feed.seen ?? []);
    const fresh = parsed.items.filter((i) => !seen.has(i.id)).reverse(); // oldest first
    const toPost = fresh.slice(-Math.max(1, opts.maxPostsPerPoll)); // a big backlog: only the newest few
    feed.pending = toPost;
    for (const item of fresh) seen.add(item.id);
    // Keep every ID that is still in the feed (newest first), then older ones up to the cap. Trimming the
    // front instead would forget items still listed in a big feed, and they'd be posted again.
    const current = parsed.items.map((i) => i.id).filter((id) => seen.has(id));
    feed.seen = [...new Set([...current, ...seen])].slice(0, Math.max(SEEN_CAP, current.length));
    store.save();
    return deliverPending(feed);
  }

  let running = null;
  function pollAll() {
    running ??= (async () => {
      let total = 0;
      for (const feed of Object.values(store.data.feeds)) {
        const guild = client.guilds.get?.(feed.guildId);
        if (!guild) continue; // bot left that server; keep the feed in case it comes back
        total += await ctx.withGuild(guild, () => (opts.enabled ? poll(feed) : 0));
      }
      return total;
    })().finally(() => { running = null; });
    return running;
  }

  const historySince = (guildId, since) => store.data.history.filter((h) => h.guildId === guildId && h.at >= since);
  ctx.rss = { store, poll, pollAll, addFeed, removeFeed, feedsOf, historySince, inspectFeed };

  client.on('ready', () => {
    const minutes = Math.max(5, Number(config.rss?.pollMinutes ?? RSS_DEFAULTS.pollMinutes));
    setTimeout(() => pollAll().catch((e) => console.warn(`[rss] ${e.message}`)), 90e3).unref?.();
    setInterval(() => pollAll().catch((e) => console.warn(`[rss] ${e.message}`)), minutes * 60e3).unref?.();
  });

  ctx.command({
    name: 'rss', category: 'Setup', perm: P.ManageGuild, usage: 'rss add <url> [#channel] [name] | preset <game|all> [#channel] | steam <game> | presets | list | remove <id> | rename <id> <name>',
    description: 'post new items from an RSS/Atom feed in a channel',
    run: async ({ message, guild, args }) => {
      const sub = args[0]?.toLowerCase();
      // A channel mention, a raw ID, or "#name" typed as plain text (when the autocomplete wasn't used).
      const channelArg = (a) => a?.match(/^<#(\d+)>$/)?.[1] ?? (/^\d{15,}$/.test(a ?? '') ? a : null)
        ?? (/^#[\w-]+$/.test(a ?? '') ? ctx.findChannel(guild, a.slice(1))?.id ?? null : null);
      const added = ({ feed, latest }) => `📰 Feed #${feed.id} added: **${feed.name ?? feed.title ?? feed.url}** → <#${feed.channelId}>. ${latest ? 'Its latest post is there as a preview; new posts will follow' : 'New posts will show up there'} (checked every ${opts.pollMinutes} minutes).`;
      if (sub === 'add') {
        const url = args[1]?.replace(/^<|>$/g, '');
        if (!url) return message.reply(`Usage: \`${config.prefix}rss add https://example.com/feed.xml #news\``);
        const explicit = channelArg(args[2]);
        const name = args.slice(explicit ? 3 : 2).join(' ').trim().slice(0, 100) || null;
        try {
          return message.reply(added(await addFeed(guild, { url, channelId: explicit ?? message.channelId, name, by: message.author?.id ?? null })));
        } catch (err) {
          return message.reply(`Couldn't add that feed: ${err.message}.`);
        }
      }
      if (sub === 'presets') {
        return message.reply(`🎮 **Steam patch-notes presets:** ${Object.entries(STEAM_PRESETS).map(([k, v]) => `\`${k}\` ${v.name}`).join(' · ')}\nAdd one with \`${config.prefix}rss preset palworld #patch-notes\`, all of them with \`${config.prefix}rss preset all #patch-notes\`, or any game with \`${config.prefix}rss steam <game name> [#channel]\`.`);
      }
      if (sub === 'preset' || sub === 'steam') {
        const explicit = args.slice(1).map(channelArg).find(Boolean);
        const words = args.slice(1).filter((a) => !channelArg(a));
        const channelId = explicit ?? message.channelId;
        let games;
        if (sub === 'preset') {
          const keys = words.map((w) => w.toLowerCase());
          if (!keys.length) return message.reply(`Usage: \`${config.prefix}rss preset <${Object.keys(STEAM_PRESETS).join('|')}|all> [#channel]\``);
          games = keys.includes('all') ? Object.values(STEAM_PRESETS) : keys.map((k) => STEAM_PRESETS[k]);
          const bad = keys.filter((k) => k !== 'all' && !STEAM_PRESETS[k]);
          if (bad.length) return message.reply(`Unknown preset: ${bad.join(', ')}. See \`${config.prefix}rss presets\`.`);
        } else {
          if (!words.length) return message.reply(`Usage: \`${config.prefix}rss steam <game name> [#channel]\``);
          const found = await findSteamApp(words.join(' '), fetchFn ?? ctx.fetch ?? fetch).catch(() => null);
          if (!found) return message.reply(`Couldn't find "${words.join(' ')}" on Steam.`);
          games = [found];
        }
        const lines = [];
        for (const g of games) {
          try {
            const r = await addFeed(guild, { url: steamNewsUrl(g.app), channelId, name: `${g.name} (Steam news)`, by: message.author?.id ?? null });
            lines.push(`✅ #${r.feed.id} ${g.name}`);
          } catch (err) {
            lines.push(`⚠️ ${g.name}: ${err.message}`);
          }
        }
        return message.reply(`📰 **Steam patch notes → <#${channelId}>**\n${lines.join('\n')}`);
      }
      if (sub === 'list') {
        const mine = feedsOf(guild.id);
        if (!mine.length) return message.reply(`No feeds yet. Add one with \`${config.prefix}rss add <url> [#channel]\`.`);
        const lines = mine.map((f) => `**#${f.id}** ${f.name ?? f.title ?? f.url} → <#${f.channelId}>${f.lastPost?.messageId ? ` · [last post](${ctx.messageUrl(guild.id, f.lastPost.channelId, f.lastPost.messageId)})` : ''}${f.lastError ? ` ⚠️ ${f.lastError}${f.failures > 1 ? ` (${f.failures} times)` : ''}` : ''}\n   <${f.url}>`);
        return message.reply(`📰 **Feeds (${mine.length}/${opts.maxFeeds}):**\n${lines.join('\n')}`);
      }
      if (sub === 'remove' || sub === 'delete') {
        const id = Number(String(args[1] ?? '').replace('#', ''));
        const feed = removeFeed(guild.id, id);
        if (!feed) return message.reply(`No feed #${args[1] ?? '?'} in this server. See \`${config.prefix}rss list\`.`);
        return message.reply(`Removed feed #${id} (${feed.name ?? feed.title ?? feed.url}).`);
      }
      if (sub === 'rename') {
        const id = Number(String(args[1] ?? '').replace('#', ''));
        const feed = store.data.feeds[id];
        const name = args.slice(2).join(' ').trim().slice(0, 100);
        if (!feed || feed.guildId !== guild.id) return message.reply(`No feed #${args[1] ?? '?'} in this server. See \`${config.prefix}rss list\`.`);
        if (!name) return message.reply(`Usage: \`${config.prefix}rss rename ${id} Patch notes\``);
        feed.name = name;
        store.save();
        return message.reply(`Feed #${id} is now called **${name}**.`);
      }
      if (sub === 'check') {
        const n = (await Promise.all(feedsOf(guild.id).map((f) => poll(f)))).reduce((a, b) => a + b, 0);
        return message.reply(n ? `Posted ${n} new item${n === 1 ? '' : 's'}.` : 'No new items.');
      }
      return message.reply(`Usage: \`${config.prefix}rss add <url> [#channel] [name]\`, \`${config.prefix}rss list\`, \`${config.prefix}rss remove <id>\`, \`${config.prefix}rss rename <id> <name>\`, \`${config.prefix}rss check\``);
    },
  });
}
