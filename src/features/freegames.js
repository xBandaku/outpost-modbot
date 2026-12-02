// Free game alerts: when a game goes free to keep (Epic, Steam, GOG, Prime Gaming...), each server
// that has a #free-games channel gets one card per game with the store, normal price, end date and
// claim link. Sources are free and keyless (see ../freegames.js). What was posted where is saved in
// data/freegames.json so restarts never repeat a game.
import { join } from 'node:path';
import { EmbedBuilder, Events, PermissionFlags } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';
import { fetchFreeGames, STORES } from '../freegames.js';

export const FREEGAMES_DEFAULTS = {
  enabled: true, channel: 'free-games', stores: ['epic', 'steam', 'gog', 'ubisoft', 'ea', 'amazon'],
  pingRole: null, pollMinutes: 30, maxPerCheck: 5, previewUpcoming: true, storeRoles: {},
};
/** Reaction for each store on the "ping me for…" role menu. */
export const STORE_EMOJI = { epic: '⚫', steam: '🔵', gog: '🟣', ubisoft: '🔷', ea: '🟠', amazon: '🟡', itch: '🔴', indiegala: '🟢', other: '⚪' };
const HISTORY_KEEP = 500;
const FORGET_AFTER_DAYS = 120;

const ts = (ms, style) => `<t:${Math.floor(ms / 1000)}:${style}>`;

/** The preview card for a game Epic will give away next. */
export function upcomingCard(offer, prefix = '!') {
  const e = new EmbedBuilder()
    .setTitle(`🔜 Free next on Epic: ${offer.title}`.slice(0, 256))
    .setURL(offer.url)
    .setColor(0x9b59b6);
  if (offer.description) e.setDescription(offer.description.length > 250 ? `${offer.description.slice(0, 247)}...` : offer.description);
  e.addFields(
    { name: 'Free from', value: `${ts(offer.startsAt, 'f')} (${ts(offer.startsAt, 'R')})`, inline: true },
    { name: 'Until', value: ts(offer.endsAt, 'f'), inline: true },
    { name: 'Normally', value: offer.worth ?? '—', inline: true },
  );
  if (offer.image) e.setImage(offer.image);
  e.setFooter({ text: `Preview · you'll get another post when it's claimable · ${prefix}freegames upcoming` });
  return e;
}

/** The card for one free game. */
export function freeGameCard(offer, prefix = '!') {
  const e = new EmbedBuilder()
    .setTitle(`🎮 ${offer.title} is free on ${offer.store}`.slice(0, 256))
    .setURL(offer.url)
    .setColor(0x2ecc71);
  if (offer.description) e.setDescription(offer.description.length > 300 ? `${offer.description.slice(0, 297)}...` : offer.description);
  e.addFields(
    { name: 'Store', value: offer.store, inline: true },
    { name: 'Normally', value: offer.worth ? `~~${offer.worth}~~ → **Free**` : '**Free**', inline: true },
    { name: 'Free until', value: offer.endsAt ? `${ts(offer.endsAt, 'f')} (${ts(offer.endsAt, 'R')})` : 'Not stated (grab it soon)', inline: true },
    { name: 'Claim', value: `[Get it on ${offer.store}](${offer.url})`, inline: false },
  );
  if (offer.image) e.setImage(offer.image);
  e.setFooter({ text: `Free to keep · source: ${offer.source} · ${prefix}freegames lists everything free right now` });
  return e;
}

export function setupFreeGames(ctx, { fetchFn } = {}) {
  const { client, config } = ctx;
  const store = new JsonFile(join(ctx.dataDir, 'freegames.json'), { posted: {}, lastCheck: 0, lastErrors: {} });
  store.data.history ??= []; // [{ guildId, key, title, store, storeId, url, worth, endsAt, at, channelId, messageId, upcoming }]
  store.data.rolePanels ??= []; // [{ guildId, channelId, messageId }]
  const opts = ctx.live(() => ({ ...FREEGAMES_DEFAULTS, ...(config.freeGames ?? {}) }));
  let latest = { offers: [], upcoming: [], at: 0 };
  let running = null;

  async function refresh() {
    const { offers, upcoming = [], errors } = await fetchFreeGames({ fetchFn: fetchFn ?? ctx.fetch ?? fetch });
    for (const [src, msg] of Object.entries(errors)) console.warn(`[freegames] ${src}: ${msg}`);
    latest = { offers, upcoming, at: Date.now() };
    store.data.lastCheck = latest.at;
    store.data.lastErrors = errors;
    return offers;
  }

  const followed = () => (Array.isArray(opts.stores) && opts.stores.length ? opts.stores : FREEGAMES_DEFAULTS.stores);
  const wanted = (offer) => followed().includes('all') || followed().includes(offer.storeId);
  const storeRole = (guild, storeId) => {
    const name = opts.storeRoles?.[storeId];
    return name ? ctx.findRole?.(guild, name) : null;
  };

  function remember(guild, offer, channelId, sent, upcoming = false) {
    store.data.history.push({
      guildId: guild.id, key: offer.key, title: offer.title, store: offer.store, storeId: offer.storeId, url: offer.url,
      worth: offer.worth ?? null, endsAt: offer.endsAt ?? null, startsAt: offer.startsAt ?? null, at: Date.now(),
      channelId, messageId: sent?.id ?? null, upcoming,
    });
    if (store.data.history.length > HISTORY_KEEP) store.data.history.splice(0, store.data.history.length - HISTORY_KEEP);
  }

  /** Link to where a game was posted in this server, if it was. */
  function postedLink(guildId, offer) {
    const keys = new Set(offer.aliases ?? [offer.key]);
    const h = [...store.data.history].reverse().find((x) => x.guildId === guildId && keys.has(x.key) && x.messageId && !x.upcoming);
    return h ? ctx.messageUrl(guildId, h.channelId, h.messageId) : null;
  }

  /** Posts the games this server hasn't seen yet. Runs inside the server's settings. */
  // One post round per server at a time: "!freegames check" during the background round joins it (no duplicates).
  const posting = new Map(); // guild id -> running postFor
  function postFor(guild, offers, upcoming = latest.upcoming ?? []) {
    if (!posting.has(guild.id)) posting.set(guild.id, postForNow(guild, offers, upcoming).finally(() => posting.delete(guild.id)));
    return posting.get(guild.id);
  }
  async function postForNow(guild, offers, upcoming) {
    if (!opts.enabled) return 0;
    const channel = ctx.findChannel(guild, opts.channel);
    if (!channel) return 0;
    const seen = (store.data.posted[guild.id] ??= {});
    const fresh = offers.filter((o) => wanted(o) && !(o.aliases ?? [o.key]).some((k) => seen[k]));
    let posted = 0;
    const pingFor = (storeId) => [opts.pingRole ? ctx.findRole?.(guild, opts.pingRole) : null, storeRole(guild, storeId)]
      .filter(Boolean).map((r) => `<@&${r.id}>`).join(' ') || undefined;
    for (const offer of fresh.slice(0, Math.max(1, opts.maxPerCheck))) {
      let sent;
      try {
        sent = await client.channels.send(channel.id, { content: pingFor(offer.storeId), embeds: [freeGameCard(offer, config.prefix)] });
      } catch (err) {
        console.warn(`[freegames] could not post in #${channel.name ?? opts.channel} (${guild.name}): ${err.message}`);
        break; // missing permission etc.; try again next check
      }
      for (const k of offer.aliases ?? [offer.key]) seen[k] = Date.now();
      remember(guild, offer, channel.id, sent);
      posted++;
      store.save();
    }
    if (opts.previewUpcoming && followed().some((s) => s === 'all' || s === 'epic')) {
      for (const up of upcoming.filter((u) => !seen[u.key]).slice(0, 3)) {
        let sent;
        try { sent = await client.channels.send(channel.id, { embeds: [upcomingCard(up, config.prefix)] }); } catch { break; }
        seen[up.key] = Date.now();
        remember(guild, up, channel.id, sent, true);
        store.save();
      }
    }
    return posted;
  }

  function forgetOld() {
    const cutoff = Date.now() - FORGET_AFTER_DAYS * 864e5;
    for (const seen of Object.values(store.data.posted)) {
      for (const [k, at] of Object.entries(seen)) if (at < cutoff) delete seen[k];
    }
  }

  /** One full round: fetch once, post to every server. Overlapping calls share the same round. */
  function check() {
    running ??= (async () => {
      try {
        const offers = await refresh();
        forgetOld();
        let total = 0;
        for (const guild of ctx.guildList()) total += await ctx.withGuild(guild, () => postFor(guild, offers));
        store.save();
        return total;
      } finally { running = null; }
    })();
    return running;
  }

  /** Free games and previews posted in a server since `since` (for the weekly digest). */
  const historySince = (guildId, since) => store.data.history.filter((h) => h.guildId === guildId && h.at >= since);

  ctx.freeGames = { check, postFor, refresh, store, historySince, postedLink, get latest() { return latest; } };

  client.on('ready', () => {
    const minutes = Math.max(10, Number(config.freeGames?.pollMinutes ?? FREEGAMES_DEFAULTS.pollMinutes));
    setTimeout(() => check().catch((e) => console.warn(`[freegames] ${e.message}`)), 60e3).unref?.();
    setInterval(() => check().catch((e) => console.warn(`[freegames] ${e.message}`)), minutes * 60e3).unref?.();
  });

  // ---------- "ping me for free games on…" role menu ----------

  async function toggleStoreRole(p, add) {
    const panel = store.data.rolePanels.find((x) => x.messageId === p.messageId);
    if (!panel || p.userId === client.user?.id) return;
    const storeId = Object.entries(STORE_EMOJI).find(([, e]) => e === p.emoji?.name)?.[0];
    if (!storeId) return;
    const guild = client.guilds.get(panel.guildId);
    if (!guild) return;
    await ctx.withGuild(guild, async () => {
      const role = storeRole(guild, storeId);
      const member = p.member ?? (await guild.members.resolve(p.userId).catch(() => null));
      if (!role || !member || member.user?.bot) return;
      try {
        if (add && !member.roles.has(role.id)) await member.roles.add(role.id);
        if (!add && member.roles.has(role.id)) await member.roles.remove(role.id);
      } catch (err) {
        console.warn(`[freegames] ${add ? 'add' : 'remove'} ${role.name}: ${err.message}`);
      }
    });
  }
  client.on(Events.MessageReactionAdd, (p) => toggleStoreRole(p, true));
  client.on(Events.MessageReactionRemove, (p) => toggleStoreRole(p, false));

  async function postRoleMenu(guild, channelId, by, source = '!freegames roles') {
    const stores = followed().includes('all') ? Object.keys(STORES) : followed().filter((s) => STORES[s]);
    const names = { ...(opts.storeRoles ?? {}) };
    const created = [];
    for (const s of stores) {
      if (names[s] && ctx.findRole(guild, names[s])) continue;
      const name = `${STORE_EMOJI[s]} ${STORES[s]} freebies`.slice(0, 100);
      let role = ctx.findRole(guild, name);
      if (!role) {
        role = await guild.createRole({ name, permissions: '0', mentionable: true, reason: '!freegames roles' });
        created.push(name);
      }
      names[s] = role.name;
    }
    ctx.settings.set(guild.id, 'freeGames.storeRoles', names, { by, source });
    const embed = ctx.card({
      kind: 'info', title: '🎮 Get pinged for free games',
      summary: 'React to get a ping when a game goes free on that store. Remove your reaction to stop.',
      details: stores.map((s) => `${STORE_EMOJI[s]} **${STORES[s]}**`),
      footer: 'Free game alerts · roles update instantly',
    });
    const sent = await client.channels.send(channelId, { embeds: [embed] });
    for (const s of stores) await sent.react(STORE_EMOJI[s]).catch(() => {});
    store.data.rolePanels.push({ guildId: guild.id, channelId, messageId: sent.id });
    store.save();
    return { sent, created, stores };
  }
  ctx.freeGames.postRoleMenu = postRoleMenu;

  ctx.command({
    name: 'freegames', usage: 'freegames [upcoming | check | stores <names...> | roles]', category: 'Fun',
    description: 'games free to keep right now (and next on Epic); staff: check now, pick stores, post the ping-role menu',
    run: async ({ message, guild, args, moderator }) => {
      const sub = args[0]?.toLowerCase();
      const staff = ctx.hasPerm(moderator, PermissionFlags.ManageGuild);
      if (['check', 'stores', 'roles'].includes(sub) && !staff) return message.reply('Only staff with **Manage Server** can do that.');
      if (sub === 'check') {
        const n = await ctx.withGuild(guild, async () => { await refresh(); return postFor(guild, latest.offers); });
        store.save();
        const where = ctx.findChannel(guild, opts.channel);
        if (!where) return message.reply(`There's no #${opts.channel} channel. Create one or pick one with \`${config.prefix}set freegames #channel\`.`);
        return message.reply(n ? `Posted ${n} new free game${n === 1 ? '' : 's'} in <#${where.id}>.` : `Nothing new; everything free right now is already in <#${where.id}>.`);
      }
      if (sub === 'stores') {
        const picked = args.slice(1).map((s) => s.toLowerCase().replace(/[,]/g, '')).filter(Boolean);
        const valid = Object.keys(STORES);
        if (!picked.length) {
          return message.reply(`Alerts cover: **${(opts.stores ?? []).join(', ')}**.\nChoose from ${valid.map((s) => `\`${s}\``).join(' ')} or \`all\`, e.g. \`${config.prefix}freegames stores epic steam gog\`.`);
        }
        const bad = picked.filter((s) => s !== 'all' && !valid.includes(s));
        if (bad.length) return message.reply(`Unknown store: ${bad.join(', ')}. Choose from ${valid.join(', ')} or all.`);
        ctx.settings.set(guild.id, 'freeGames.stores', picked, { by: message.author?.id, channelId: message.channelId, source: '!freegames' });
        return message.reply(`Free game alerts now cover: **${picked.join(', ')}**.`);
      }
      if (sub === 'roles') {
        try {
          const r = await postRoleMenu(guild, message.channelId, message.author?.id);
          return message.reply(`🎮 Role menu posted for ${r.stores.length} stores.${r.created.length ? ` Created: ${r.created.join(', ')}.` : ''} Each free game now pings its store's role.`);
        } catch (err) {
          return message.reply(`Couldn't post the role menu: ${err.message}. The bot needs **Manage Roles** and its role above the new roles.`);
        }
      }
      if (!latest.at || Date.now() - latest.at > 10 * 60e3) await refresh().catch(() => {});
      if (sub === 'upcoming' || sub === 'next') {
        if (!latest.upcoming?.length) return message.reply('Epic hasn\'t announced its next free game yet.');
        return message.reply(`🔜 **Free next on Epic:**\n${latest.upcoming.map((u) => `• **[${u.title}](${u.url})**${u.worth ? ` (normally ${u.worth})` : ''}, free ${ts(u.startsAt, 'R')} until ${ts(u.endsAt, 'f')}`).join('\n')}`);
      }
      const list = latest.offers.filter(wanted);
      if (!list.length) return message.reply('No free-to-keep games right now on the stores this server follows.');
      const lines = list.slice(0, 15).map((o) => {
        const jump = postedLink(guild.id, o);
        return `• **[${o.title}](${o.url})** on ${o.store}${o.worth ? ` (normally ${o.worth})` : ''}${o.endsAt ? `, until ${ts(o.endsAt, 'R')}` : ''}${jump ? ` · [post](${jump})` : ''}`;
      });
      const next = latest.upcoming?.[0];
      return message.reply(`🎮 **Free to keep right now:**\n${lines.join('\n')}${list.length > 15 ? `\n…and ${list.length - 15} more.` : ''}${next ? `\n🔜 Next on Epic: **${next.title}** ${ts(next.startsAt, 'R')}` : ''}`);
    },
  });
}
