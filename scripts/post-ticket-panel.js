// One-off: posts the ticket panel (with categories) in #tickets and deletes the old panels there.
// Stop the bot first (pm2 stop modbot) so the two don't both write data/support.json.
// Usage: node --env-file=.env scripts/post-ticket-panel.js [channel-name] [--keep-old]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Client, Events } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupSupport } from '../src/features/support.js';
import { JsonFile } from '../src/jsonfile.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const args = process.argv.slice(2);
const channelName = args.find((a) => !a.startsWith('--')) ?? 'tickets';
const OUTPOST_URL = process.env.OUTPOST_URL ?? 'https://outpost.unknowngamer.dev';
const dataDir = join(ROOT, 'data');

const client = await Client.fromDiscovery(OUTPOST_URL);
const ctx = createContext({ client, config, dataDir, appUrl: OUTPOST_URL.replace(/\/$/, '') });
setupSupport(ctx);

client.on(Events.Ready, async () => {
  let code = 0;
  try {
    await new Promise((r) => setTimeout(r, 3000));
    const guild = ctx.guildList()[0];
    const channel = guild && ctx.findChannel(guild, channelName);
    if (!channel) throw new Error(`#${channelName} not found`);
    const oldPanels = new JsonFile(join(dataDir, 'support.json'), { panels: [] }).data.panels ?? [];

    await ctx.commands.get('ticketpanel').run({ message: { id: 'script', channelId: channel.id, delete: async () => {} } });
    console.log(`Posted the ticket panel in #${channel.name}.`);

    if (!args.includes('--keep-old')) {
      const store = new JsonFile(join(dataDir, 'support.json'), { threads: {}, panels: [] });
      for (const id of oldPanels) {
        const msg = await client.channels.fetchMessage(channel.id, id).catch(() => null);
        if (msg) {
          await msg.delete();
          console.log(`Deleted old panel ${id}.`);
        } else {
          console.log(`Old panel ${id} is not in #${channel.name} (left alone, still works).`);
          continue;
        }
        store.data.panels = store.data.panels.filter((p) => p !== id);
      }
      store.save();
    }
  } catch (err) {
    console.error(`Failed: ${err.message}`);
    code = 1;
  }
  process.exit(code);
});

await client.login(process.env.BOT_TOKEN);
