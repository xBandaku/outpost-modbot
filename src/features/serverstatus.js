// Game server status panel: one card in #server-status that the bot keeps up to date (edits the same
// message every couple of minutes, only when something changed), showing each game server as
// 🟢/🔴 with players, map and version. Staff add servers with !status add.
import { join } from 'node:path';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { EmbedBuilder, PermissionFlags } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';
import { queryServer } from '../serverquery.js';
import { isPrivateAddress } from '../rss.js';

export const STATUS_DEFAULTS = { channel: 'server-status', intervalMinutes: 2, maxServers: 10, trustedGuilds: [], announceChanges: false };
export const STATUS_TYPES = { a2s: 27015, palworld: 8212, tcp: null, http: 80 };
const GAME_ICONS = [[/palworld|pal/i, '🌿'], [/ark/i, '🦖'], [/dune/i, '🏜️'], [/once.?human/i, '🦋'], [/windrose/i, '🧭'], [/minecraft/i, '⛏️'], [/valheim/i, '🪓'], [/rust/i, '🛢️']];
const iconFor = (name) => GAME_ICONS.find(([re]) => re.test(name))?.[1] ?? '🎮';

export function statusCard(guildName, servers, results, now = Date.now()) {
  const up = servers.filter((s) => results[s.id]?.online).length;
  const e = new EmbedBuilder()
    .setTitle(`📡 ${guildName} game servers`)
    .setColor(!servers.length ? 0x95a5a6 : up === servers.length ? 0x2ecc71 : up ? 0xf1c40f : 0xe74c3c)
    .setDescription(servers.length ? `**${up}/${servers.length}** online` : 'No servers yet. Staff: `!status add <name> <a2s|palworld|tcp|http> <host:port>`');
  for (const s of servers) {
    const r = results[s.id];
    const lines = !r ? ['⏳ checking…'] : r.online ? [
      `🟢 **Online**${r.ping != null ? ` · ${r.ping} ms` : ''}`,
      r.players != null ? `👥 ${r.players}${r.maxPlayers ? `/${r.maxPlayers}` : ''} players` : null,
      r.map ? `🗺️ ${r.map}` : null,
      r.version ? `🏷️ v${String(r.version).replace(/^v/i, '')}` : null,
    ].filter(Boolean) : [`🔴 **Offline**${r.error ? ` · ${r.error}` : ''}`, s.downSince ? `since <t:${Math.floor(s.downSince / 1000)}:R>` : null].filter(Boolean);
    e.addFields({ name: `${iconFor(`${s.name} ${s.game ?? ''}`)} ${s.name}`.slice(0, 256), value: lines.join('\n').slice(0, 1000), inline: true });
  }
  e.setFooter({ text: `Updated every few minutes · last check` }).setTimestamp(new Date(now));
  return e;
}

const PALWORLD_TRUSTED_ONLY = "palworld checks use the bot owner's admin password, so they only work on trusted servers";

export function setupServerStatus(ctx, { query = queryServer, resolve = (h) => lookup(h, { all: true }) } = {}) {
  const { client, config } = ctx;
  const store = new JsonFile(join(ctx.dataDir, 'serverstatus.json'), { next: 1, guilds: {} });
  const opts = ctx.live(() => ({ ...STATUS_DEFAULTS, ...(config.serverStatus ?? {}) }));
  const results = {}; // server id -> last result
  const lastCard = {}; // guild id -> JSON of last panel
  const g = (guildId) => (store.data.guilds[guildId] ??= { servers: [], panel: null });

  /** Servers on private networks (or the VPS itself) are only allowed for trusted servers. */
  const trusted = (guildId) => (opts.trustedGuilds ?? []).includes(guildId);
  async function targetAllowed(guildId, host) {
    if (trusted(guildId)) return null;
    if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) return 'private addresses are only allowed for trusted servers';
    const addrs = isIP(host) ? [{ address: host }] : await resolve(host).catch(() => []);
    if (!addrs.length) return "that host couldn't be found";
    if (addrs.some((a) => isPrivateAddress(a.address))) return 'private addresses are only allowed for trusted servers';
    return null;
  }

  async function checkGuild(guild) {
    const entry = g(guild.id);
    for (const s of entry.servers) {
      const prev = results[s.id];
      // Re-check the address every time (the name could now point somewhere private), and never send the
      // bot owner's Palworld admin password to a host chosen by an untrusted server.
      const bad = s.type === 'palworld' && !trusted(guild.id) ? PALWORLD_TRUSTED_ONLY : await targetAllowed(guild.id, s.host);
      const r = bad ? { online: false, error: bad } : await query(s).catch((err) => ({ online: false, error: err.message }));
      results[s.id] = r;
      if (!r.online && !s.downSince) s.downSince = Date.now();
      if (r.online) s.downSince = null;
      if (opts.announceChanges && prev && prev.online !== r.online && entry.panel) {
        await client.channels.send(entry.panel.channelId, `${r.online ? '🟢' : '🔴'} **${s.name}** is ${r.online ? 'back online' : 'offline'}.`).catch(() => {});
      }
    }
    store.save();
    await updatePanel(guild);
  }

  async function updatePanel(guild, force = false) {
    const entry = g(guild.id);
    const panel = entry.panel;
    if (!panel) return false;
    const card = statusCard(guild.name, entry.servers, results);
    const json = JSON.stringify({ ...card.toJSON(), timestamp: null });
    if (!force && lastCard[guild.id] === json) return false; // nothing changed: no API call
    try {
      await client.rest.patch(`/channels/${entry.panel.channelId}/messages/${entry.panel.messageId}`, { body: { embeds: [card.toJSON()] } });
      if (entry.panel === panel) lastCard[guild.id] = json;
      return true;
    } catch (err) {
      if (entry.panel === panel && (err?.statusCode === 404 || /unknown message/i.test(err?.message ?? ''))) {
        entry.panel = null;
        store.save();
      }
      console.warn(`[status] panel update in ${guild.name}: ${err.message}`);
      return false;
    }
  }

  let running = null;
  function tick() {
    running ??= (async () => {
      for (const guild of ctx.guildList()) {
        if (!g(guild.id).servers.length && !g(guild.id).panel) continue;
        await ctx.withGuild(guild, () => checkGuild(guild));
      }
    })().finally(() => { running = null; });
    return running;
  }

  /** Adds a server (used by !status add and the dashboard). Throws a readable Error. */
  async function addServer(guild, { name, type, address, by = null }) {
    const entry = g(guild.id);
    type = String(type ?? '').toLowerCase();
    name = String(name ?? '').replace(/^"|"$/g, '').trim();
    if (!name || !(type in STATUS_TYPES) || !address) throw new Error(`give a name, a type (${Object.keys(STATUS_TYPES).join('/')}) and an address`);
    let host; let port; let url = null;
    if (type === 'http') {
      try { const u = new URL(address); if (!/^https?:$/.test(u.protocol)) throw new Error(); host = u.hostname; port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80); url = u.href; } catch { throw new Error('for http, give a full URL like https://example.com/health'); }
    } else {
      const m = /^\[?([^\]\s]+?)\]?(?::(\d{1,5}))?$/.exec(String(address).trim());
      host = m?.[1]; port = Number(m?.[2] ?? STATUS_TYPES[type]);
      if (!host || !port || port > 65535) throw new Error('give the address as host:port, e.g. 203.0.113.5:27015');
    }
    if (type === 'palworld' && !trusted(guild.id)) throw new Error(PALWORLD_TRUSTED_ONLY);
    const bad = await targetAllowed(guild.id, host);
    if (bad) throw new Error(bad);
    if (entry.servers.length >= opts.maxServers) throw new Error(`this server already tracks ${entry.servers.length} game servers (limit ${opts.maxServers})`);
    const s = { id: store.data.next++, name: name.slice(0, 60), type, host, port, url, game: name, addedBy: by };
    entry.servers.push(s);
    store.save();
    results[s.id] = await query(s).catch((err) => ({ online: false, error: err.message }));
    await updatePanel(guild);
    return { server: s, result: results[s.id] };
  }

  async function removeServer(guild, id) {
    const entry = g(guild.id);
    const i = entry.servers.findIndex((s) => s.id === Number(id));
    if (i === -1) return null;
    const [s] = entry.servers.splice(i, 1);
    delete results[s.id];
    store.save();
    await updatePanel(guild);
    return s;
  }

  const postings = new Map();
  async function postPanel(guild, channel) {
    const previous = postings.get(guild.id) ?? Promise.resolve();
    const pending = previous.catch(() => {}).then(() => publishPanel(guild, channel));
    postings.set(guild.id, pending);
    try { return await pending; }
    finally { if (postings.get(guild.id) === pending) postings.delete(guild.id); }
  }

  async function publishPanel(guild, channel) {
    const entry = g(guild.id);
    await checkGuild(guild).catch(() => {});
    const card = statusCard(guild.name, entry.servers, results);
    const previous = entry.panel;
    if (previous?.channelId === channel.id) {
      if (await updatePanel(guild, true)) return previous;
      if (entry.panel) throw new Error('Could not refresh the existing status panel.');
    }
    const sent = await client.channels.send(channel.id, { embeds: [card] });
    entry.panel = { channelId: channel.id, messageId: sent.id };
    lastCard[guild.id] = JSON.stringify({ ...card.toJSON(), timestamp: null });
    store.save();
    if (previous && previous.channelId !== channel.id) {
      try { await client.rest.delete(`/channels/${previous.channelId}/messages/${previous.messageId}`); }
      catch (err) {
        if (err?.statusCode !== 404 && !/unknown message/i.test(err?.message ?? '')) {
          throw new Error(`New panel posted. Could not remove old message ${previous.messageId} in <#${previous.channelId}>.`, { cause: err });
        }
      }
    }
    return entry.panel;
  }

  ctx.serverStatus = { store, results, checkGuild, updatePanel, tick, targetAllowed, addServer, removeServer, postPanel, serversOf: (gid) => g(gid).servers, panelOf: (gid) => g(gid).panel, options: () => opts };
  client.on('ready', () => {
    const minutes = Math.max(1, Number(config.serverStatus?.intervalMinutes ?? STATUS_DEFAULTS.intervalMinutes));
    setTimeout(() => tick().catch((e) => console.warn(`[status] ${e.message}`)), 30e3).unref?.();
    setInterval(() => tick().catch((e) => console.warn(`[status] ${e.message}`)), minutes * 60e3).unref?.();
  });

  ctx.command({
    name: 'status', category: 'Fun', usage: 'status | status add <name> <type> <host:port> | remove <id> | panel [#channel]',
    description: 'game server status; staff: add servers and post the self-updating panel',
    run: async ({ message, guild, args, moderator }) => {
      const sub = args[0]?.toLowerCase();
      const entry = g(guild.id);
      const staff = ctx.hasPerm(moderator, PermissionFlags.ManageGuild);
      if (['add', 'remove', 'panel'].includes(sub) && !staff) return message.reply('Only staff with **Manage Server** can do that.');
      if (sub === 'add') {
        // !status add ARK PvE a2s 1.2.3.4:27015   (name may be several words; type and address come last)
        const usage = `Usage: \`${config.prefix}status add <name> <${Object.keys(STATUS_TYPES).join('|')}> <host:port>\`, e.g. \`${config.prefix}status add ARK PvE a2s 203.0.113.5:27015\``;
        if (args.length < 4) return message.reply(usage);
        try {
          const { server: s, result: r } = await addServer(guild, { name: args.slice(1, -2).join(' '), type: args.at(-2), address: args.at(-1), by: message.author?.id ?? null });
          return message.reply(`📡 Added **${s.name}** (#${s.id}, ${s.type} ${s.host}:${s.port}): ${r.online ? `🟢 online${r.players != null ? `, ${r.players} players` : ''}` : `🔴 not answering (${r.error ?? 'offline'})`}.`);
        } catch (err) { return message.reply(`Can't add that: ${err.message}. ${/give a name/.test(err.message) ? usage : ''}`.trim()); }
      }
      if (sub === 'remove') {
        const s = await removeServer(guild, String(args[1] ?? '').replace('#', ''));
        return message.reply(s ? `Removed **${s.name}**.` : `No game server #${args[1] ?? '?'} here. See \`${config.prefix}status\`.`);
      }
      if (sub === 'panel') {
        const id = args[1]?.match(/^<#(\d+)>$/)?.[1];
        const channel = id ? guild.channels.get?.(id) : ctx.findChannel(guild, opts.channel);
        if (!channel) return message.reply(`There's no ${ctx.channelLabel(guild, opts.channel)} channel. Use \`${config.prefix}status panel #channel\`.`);
        await postPanel(guild, channel);
        return message.reply(`📡 Status panel posted in <#${channel.id}>. It updates itself every ${opts.intervalMinutes} min.`);
      }
      if (!entry.servers.length) return message.reply(`No game servers are tracked yet.${staff ? ` Add one with \`${config.prefix}status add <name> <a2s|palworld|tcp|http> <host:port>\`.` : ''}`);
      return message.reply({ embeds: [statusCard(guild.name, entry.servers, results)] });
    },
  });
}
