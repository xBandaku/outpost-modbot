// Per-server data housekeeping (storage itself is in jsonfile.js / partitions.js):
// - The bot is removed from a server: its folder is archived to data/servers/_left/ and its data dropped.
// - The bot is added back within 30 days: the archive is restored, so cases, levels etc. come back.
// - Archives older than 30 days are deleted at startup and daily.
// - !exportdata: a server's owner (or a bot owner) gets that server's data files.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { archiveGuild, restoreGuild, pruneArchives, serverSizes, saveAll } from '../jsonfile.js';

export const KEEP_LEFT_DAYS = 30;

export function setupServerData(ctx) {
  const { client, config } = ctx;
  const dir = (g) => join(ctx.dataDir, 'servers', g);

  client.on?.(Events.GuildDelete, (guild) => {
    if (!guild?.id) return;
    const r = archiveGuild(ctx.dataDir, guild.id);
    console.log(`[data] left ${guild.name ?? guild.id}: archived its data (${r.removed} entries) for ${KEEP_LEFT_DAYS} days`);
  });
  client.on?.(Events.GuildCreate, (guild) => {
    if (!guild?.id) return;
    const n = restoreGuild(ctx.dataDir, guild.id);
    if (n) console.log(`[data] back in ${guild.name ?? guild.id}: restored its data (${n} files)`);
  });

  const prune = () => {
    const gone = pruneArchives(ctx.dataDir, KEEP_LEFT_DAYS);
    if (gone.length) console.log(`[data] deleted archived data of ${gone.length} server(s) left over ${KEEP_LEFT_DAYS} days ago`);
  };
  prune();
  setInterval(prune, 864e5).unref?.();

  ctx.serverSizes = () => serverSizes(ctx.dataDir);

  ctx.command({
    name: 'exportdata', category: 'Setup', usage: 'exportdata',
    description: 'server owner: get this server\'s bot data (cases, warnings, levels, settings...) as files',
    run: async ({ message, guild }) => {
      if (guild.ownerId !== message.author.id && !ctx.isBotOwner(message.author)) return message.reply('Only the server owner can export its data.');
      saveAll(); // write the latest first
      const folder = dir(guild.id);
      const files = existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith('.json')) : [];
      if (!files.length) return message.reply('This server has no saved data yet.');
      const attach = files.slice(0, 10).map((f) => ({ name: f, data: readFileSync(join(folder, f)) }));
      const kb = Math.round(attach.reduce((s, f) => s + f.data.length, 0) / 1024);
      const user = await client.users?.resolve?.(message.author.id).catch(() => null);
      // Sent by DM: cases and warnings shouldn't land in a public channel.
      const ok = await user?.send?.({ content: `📦 **${guild.name}** data export (${files.length} files, ${kb} KB). This is everything the bot stores for your server.${files.length > 10 ? ` First 10 shown; the rest are in \`data/servers/${guild.id}/\`.` : ''}`, files: attach }).then(() => true).catch(() => false);
      await message.reply(ok ? '📦 Sent you the export by DM.' : `I couldn't DM you. Open your DMs for this server and try \`${config.prefix}exportdata\` again.`);
    },
  });
}
