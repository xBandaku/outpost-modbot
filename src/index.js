// Outpost_Guard: starts the client, loads each feature, and routes commands.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Client, Events } from '@fluxerjs/core';
import { createContext } from './context.js';
import { Settings, guildIdOf } from './settings.js';
import { RecentRemovals } from './removals.js';
import { setupModeration } from './features/moderation.js';
import { setupMembers } from './features/members.js';
import { setupLogging } from './features/logging.js';
import { setupReactionRoles } from './features/roles.js';
import { setupFun } from './features/fun.js';
import { setupHealth } from './features/health.js';
import { setupTools } from './features/tools.js';
import { setupSupport } from './features/support.js';
import { setupLevels } from './features/levels.js';
import { setupSchedule } from './features/schedule.js';
import { setupProtection } from './features/protection.js';
import { setupLogActions } from './features/logactions.js';
import { setupVerification } from './features/verification.js';
import { setupAppeals } from './features/appeals.js';
import { setupReport } from './features/report.js';
import { setupSummary } from './features/summary.js';
import { setupBackup } from './features/backup.js';
import { setupPolls } from './features/poll.js';
import { setupGuard } from './features/guard.js';
import { setupReminders } from './features/remind.js';
import { setupSelfCheck } from './features/selfcheck.js';
import { setupServerSettings } from './features/serversettings.js';
import { setupWizard } from './features/setup.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// config.json = defaults for every server; each server's !set changes live in data/settings.json.
const settings = new Settings(JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8')), join(ROOT, 'data', 'settings.json'));
const config = settings.proxy();

const OUTPOST_URL = process.env.OUTPOST_URL ?? 'https://outpost.unknowngamer.dev';
const TOKEN = process.env.BOT_TOKEN;
if (!TOKEN) {
  console.error('BOT_TOKEN is not set. Copy .env.example to .env and paste your bot token.');
  process.exit(1);
}

// Self-hosted Outpost: discovery reads /.well-known/fluxer to find the API and gateway.
// Keeping recent messages in memory lets the message logger show the text of deleted messages.
const client = await Client.fromDiscovery(OUTPOST_URL, { cache: { messages: config.logging?.cachedMessagesPerChannel ?? 200 } });

// Every event handler runs "inside" the server the event came from, so `config` reads give that
// server's settings. Events with no server (DMs, ready) see the defaults.
const on = client.on.bind(client);
client.on = (event, handler) => on(event, (...args) => settings.run(guildIdOf(args), () => handler(...args)));

const ctx = createContext({ client, config, dataDir: join(ROOT, 'data'), appUrl: OUTPOST_URL.replace(/\/$/, '') });
ctx.settings = settings;
/** Runs fn with a given server's settings in effect (for timers and loops outside events). */
ctx.withGuild = (guildOrId, fn) => settings.run(typeof guildOrId === 'string' ? guildOrId : guildOrId?.id, fn);
ctx.removals = new RecentRemovals();

setupSummary(ctx); // first, so ctx.stat exists for everything else
setupModeration(ctx);
setupMembers(ctx);
setupLogging(ctx);
setupReactionRoles(ctx);
setupFun(ctx);
setupTools(ctx, { configPath: join(ROOT, 'config.json') });
setupSupport(ctx);
setupAppeals(ctx); // must come after support: it wraps the modmail DM handler
setupLevels(ctx);
setupSchedule(ctx);
setupProtection(ctx); // honeypot + anti-nuke
setupLogActions(ctx); // reaction controls on log cards
setupVerification(ctx); // ✅ gate before the Member role
setupReport(ctx); // !report to staff
setupBackup(ctx, { projectRoot: ROOT }); // nightly copy of data/ to OneDrive
setupPolls(ctx); // !poll in #polls
setupGuard(ctx); // alt detection + raid mode slowmode
setupReminders(ctx); // !remind for staff
setupSelfCheck(ctx); // warns in #automod-log if the bot can't post where it needs to
setupServerSettings(ctx); // !settings / !set per server
setupWizard(ctx); // !setup creates what a server is missing
setupHealth(ctx); // shutdown, crash and reconnect handling

// ---------- !help, built from every registered command ----------

ctx.command({
  name: 'help', usage: 'help', description: 'this list',
  run: async ({ message, moderator }) => {
    const byCategory = new Map();
    for (const c of ctx.commands.values()) {
      if (c.perm && !moderator.permissions.has(c.perm)) continue; // only show what this person can use
      if (!byCategory.has(c.category)) byCategory.set(c.category, []);
      byCategory.get(c.category).push(`\`${config.prefix}${c.usage}\` ${c.description}`);
    }
    const order = ['General', 'Fun', 'Moderation', 'Setup'];
    const sections = [...byCategory.entries()]
      .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
      .map(([cat, lines]) => `**${cat}**\n${lines.join('\n')}`);
    // Outpost caps a message at 4,000 characters; send the list in chunks so new commands can't break it.
    const chunks = [''];
    for (const section of sections) {
      if (chunks.at(-1).length + section.length + 2 > 1900) chunks.push('');
      chunks[chunks.length - 1] += (chunks.at(-1) ? '\n\n' : '') + section;
    }
    await message.reply(chunks[0]);
    for (const extra of chunks.slice(1)) await client.channels.send(message.channelId, extra);
  },
});

// ---------- message routing ----------

async function handleCommand(message, guild, author) {
  const [name, ...args] = message.content.slice(config.prefix.length).trim().split(/\s+/);
  const command = ctx.commands.get(name?.toLowerCase());
  if (!command) return;

  // Auto-delete: the bot's replies to this command (and the command itself) vanish after N seconds,
  // except for commands whose output people want to keep reading (see autoDelete.keep).
  const ad = config.autoDelete ?? {};
  const secs = (ad.commandReplySeconds ?? 0) > 0 && !(ad.keep ?? []).includes(command.name) ? ad.commandReplySeconds : 0;
  // Replies quote the command message. If that message is already gone (deleted by someone, or by
  // a ban's message clean-up), quoting it fails; post a normal message instead so the result still shows.
  const original = message.reply.bind(message);
  message.reply = async (...a) => {
    let sent;
    try {
      sent = await original(...a);
    } catch (err) {
      if (err?.code !== 'UNKNOWN_MESSAGE' && err?.statusCode !== 404) throw err;
      sent = await client.channels.send(message.channelId, a[0]);
    }
    ctx.autoDelete(sent, secs);
    return sent;
  };
  if (secs > 0 && ad.deleteCommand) ctx.autoDelete(message, secs);
  if (command.perm && !author.permissions.has(command.perm)) {
    return message.reply("You don't have permission to use that command.");
  }

  let target = null;
  if (command.needsMember) {
    const id = ctx.targetId(message, args[0]);
    if (!id) return message.reply(`Usage: \`${config.prefix}${command.usage}\``);
    target = await guild.members.resolve(id).catch(() => null);
    if (!target) return message.reply("That user isn't in this server.");
  }

  try {
    await command.run({ message, guild, args, target, moderator: author, reason: args.slice(1).join(' ') || 'No reason given' });
  } catch (err) {
    console.error(`[command ${name}]`, err);
    await message.reply(`Something went wrong: ${err.message}`).catch(() => {});
  }
}

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot) return;
  if (!message.guildId) return ctx.onDirectMessage?.(message); // DMs go to modmail
  try {
    const guild = message.guild ?? (await message.resolveGuild());
    if (!guild) return;
    const author = message.member ?? (await guild.members.resolve(message.author.id));
    if (await ctx.onUserMessage(message, guild, author)) return; // automod removed it
    if (message.content.startsWith(config.prefix)) await handleCommand(message, guild, author);
  } catch (err) {
    console.error('[messageCreate]', err);
  }
});

client.on(Events.Ready, async () => {
  console.log(`Logged in as ${client.user.username}. Watching ${client.guilds.size} server(s). ${ctx.commands.size} commands loaded.`);
  for (const guild of ctx.guildList()) await guild.members.fetchMe().catch(() => {});
});


try {
  await client.login(TOKEN);
} catch (err) {
  console.error(`Could not log in to ${OUTPOST_URL}: ${err.message}`);
  console.error('Check BOT_TOKEN in .env. Use a token from Outpost > User settings > Applications, not fluxer.app.');
  process.exit(1);
}
