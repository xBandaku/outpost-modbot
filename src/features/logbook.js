// Keeps a copy of the cards the bot posts to its log channels (mod log, automod log, ...) so the web
// dashboard can show them. Last 300 per server, in data/logbook.json.
import { join } from 'node:path';
import { JsonFile } from '../jsonfile.js';

const KEEP = 300;

export function setupLogbook(ctx) {
  const store = new JsonFile(join(ctx.dataDir, 'logbook.json'), { guilds: {} });
  const original = ctx.log.bind(ctx);
  let timer = null;
  const saveSoon = () => { timer ??= setTimeout(() => { timer = null; store.save(); }, 2000); timer.unref?.(); };

  function record(guildId, channel, embed, content, posted = true) {
    let e = {};
    try { e = embed?.toJSON ? embed.toJSON() : (embed ?? {}); } catch { /* not an embed */ }
    const list = (store.data.guilds[guildId] ??= []);
    list.push({
      at: Date.now(), channel, title: String(e.title ?? '').slice(0, 200), description: String(e.description ?? content ?? '').slice(0, 1500),
      color: e.color ?? null, posted, fields: (e.fields ?? []).slice(0, 8).map((f) => ({ name: String(f.name).slice(0, 100), value: String(f.value).slice(0, 300) })),
    });
    if (list.length > KEEP) list.splice(0, list.length - KEEP);
    saveSoon();
  }

  ctx.log = async (guild, channelName, embed, content) => {
    const sent = await original(guild, channelName, embed, content);
    if (guild?.id) record(guild.id, channelName, embed, content, !!sent);
    return sent;
  };
  ctx.logbook = { store, record, list: (guildId, limit = 100) => (store.data.guilds[guildId] ?? []).slice(-limit).reverse(), flush: () => store.save() };
}
