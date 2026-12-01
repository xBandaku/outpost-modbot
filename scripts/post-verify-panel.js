// One-off: posts the verification panel in #verify (or the channel named as the first argument).
// Stop the bot first (pm2 stop modbot) so the two don't both write data/verification.json.
// Usage: node --env-file=.env scripts/post-verify-panel.js [channel-name] [--create]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Client, Events, ChannelType } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupVerification } from '../src/features/verification.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const args = process.argv.slice(2);
const create = args.includes('--create');
const channelName = args.find((a) => !a.startsWith('--')) ?? 'verify';
const OUTPOST_URL = process.env.OUTPOST_URL ?? 'https://outpost.unknowngamer.dev';

const client = await Client.fromDiscovery(OUTPOST_URL);
const ctx = createContext({ client, config, dataDir: join(ROOT, 'data'), appUrl: OUTPOST_URL.replace(/\/$/, '') });
setupVerification(ctx);

client.on(Events.Ready, async () => {
  let code = 0;
  try {
    // Servers finish loading just after Ready; give them a moment.
    await new Promise((r) => setTimeout(r, 3000));
    const guild = ctx.guildList()[0];
    if (!guild) throw new Error('the bot is not in any server');
    let channel = ctx.findChannel(guild, channelName);
    if (!channel && create) {
      // Everyone can read and react here, but only the bot can post, so the panel stays on its own.
      channel = await guild.createChannel({ name: channelName, type: ChannelType.GuildText, topic: 'React ✅ on the message below to get access to the server.' });
      const P = ctx.PermissionFlags;
      await channel.permissionOverwrites.edit(guild.id, { type: 0, allow: [P.ViewChannel, P.ReadMessageHistory, P.AddReactions], deny: [P.SendMessages] })
        .catch((e) => console.warn(`Created #${channelName} but couldn't set @everyone permissions: ${e.message}`));
      await channel.permissionOverwrites.edit(client.user.id, { type: 1, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AddReactions, P.ManageMessages] })
        .catch((e) => console.warn(`Couldn't add the bot's own permissions on #${channelName}: ${e.message}`));
      console.log(`Created #${channel.name}.`);
    }
    if (!channel) throw new Error(`#${channelName} not found in ${guild.name} (add --create to make it)`);
    let replied = null;
    await ctx.commands.get('verifypanel').run({
      guild,
      message: { id: 'script', channelId: channel.id, delete: async () => {}, reply: async (t) => { replied = t; } },
    });
    if (replied) throw new Error(replied);
    console.log(`Posted the verification panel in #${channel.name}.`);
  } catch (err) {
    console.error(`Failed: ${err.message}`);
    code = 1;
  }
  await client.destroy?.();
  process.exit(code);
});

await client.login(process.env.BOT_TOKEN);
