// Outpost Head Bot: starts the client, loads each feature, and routes commands.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Client, Events } from '@fluxerjs/core';
import { createContext } from './context.js';
import { Settings, guildIdOf } from './settings.js';
import { RecentRemovals } from './removals.js';
import { RateLimitQueue, TtlCache } from './ratelimit.js';
import { setupDiagnostics } from './features/diagnostics.js';
import { setupFreeGames } from './features/freegames.js';
import { setupRss } from './features/rss.js';
import { setupAiChat } from './features/aichat.js';
import { setupAutoSetup } from './features/autosetup.js';
import { setupChannelCheck } from './features/channelcheck.js';
import { setupSettingsAudit } from './features/settingsaudit.js';
import { setupDigest } from './features/digest.js';
import { setupLfg } from './features/lfg.js';
import { setupServerStatus } from './features/serverstatus.js';
import { setupLogbook } from './features/logbook.js';
import { setupDashboard } from './features/dashboard.js';
import { setupRouter } from './router.js';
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
import { setupBotStatus } from './features/botstatus.js';
import { setupCommunity } from './features/community.js';
import { setupServerData } from './features/serverdata.js';
import { setupVoice } from './features/voice.js';
import { setupDebug } from './features/debug.js';
import { setupWhois } from './features/whois.js';
import { setupAutoDeletePicker } from './features/autodelete.js';
import { setupSuggestions } from './features/suggestions.js';
import { setupTags } from './features/tags.js';
import { setupTempRoles } from './features/temprole.js';
import { setupDeployNotice } from './features/deploynotice.js';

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

// Every API call goes through one queue: per-bucket ordering, global pacing, 429 retries with jitter.
const apiQueue = new RateLimitQueue(config.rateLimit ?? {});
apiQueue.install(client.rest);

// Every event handler runs "inside" the server the event came from, so `config` reads give that
// server's settings. Events with no server (DMs, ready) see the defaults.
const on = client.on.bind(client);
client.on = (event, handler) => on(event, (...args) => settings.run(guildIdOf(args), () => handler(...args)));

const ctx = createContext({ client, config, dataDir: join(ROOT, 'data'), appUrl: OUTPOST_URL.replace(/\/$/, '') });
ctx.settings = settings;
setupLogbook(ctx); // keeps the log-channel cards for the dashboard
/** Runs fn with a given server's settings in effect (for timers and loops outside events). */
ctx.withGuild = (guildOrId, fn) => settings.run(typeof guildOrId === 'string' ? guildOrId : guildOrId?.id, fn);
ctx.removals = new RecentRemovals();
ctx.api = apiQueue;
ctx.auditCache = new TtlCache({ ttlMs: 3000 }); // several leaves/kicks at once share one activity-log read

setupSummary(ctx); // first, so ctx.stat exists for everything else
setupSettingsAudit(ctx); // records every settings change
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
setupBackup(ctx, { projectRoot: ROOT }); // nightly copy of data/ to backup.dir
setupPolls(ctx); // !poll in #polls
setupGuard(ctx); // alt detection + raid mode slowmode
setupReminders(ctx); // !remind for staff
setupSelfCheck(ctx); // warns in #automod-log if the bot can't post where it needs to
setupServerSettings(ctx); // !settings / !set per server
setupWizard(ctx); // !setup creates what a server is missing
setupDiagnostics(ctx); // !apistats
setupFreeGames(ctx); // free game alerts in #free-games
setupRss(ctx); // !rss feeds
setupAiChat(ctx); // AI chat replies (off by default, needs a key)
setupAutoSetup(ctx); // !autosetup suggests settings, applies on ✅
setupChannelCheck(ctx); // !fixchannels (names → IDs) and !ignored
setupDigest(ctx); // weekly free games + feeds digest
setupLfg(ctx); // !lfg posts in the looking-for-group forum
setupServerStatus(ctx); // self-updating game server status panel
setupCommunity(ctx); // birthdays, counting channel, !stars, !levelreward
setupSuggestions(ctx); // !suggest + staff decisions
setupTags(ctx); // !tag saved answers
setupTempRoles(ctx); // !temprole, removed on time even after restarts
setupAutoDeletePicker(ctx); // "how long should bot replies stay?" after !setup / !autosetup
setupWhois(ctx); // !whois member record card
setupDeployNotice(ctx); // "updated to abc1234" after each deploy
setupDebug(ctx); // !debug owner testing tools
setupVoice(ctx); // temporary voice rooms + stats channels
setupServerData(ctx); // per-server data: archive on leave, restore on rejoin, !exportdata
setupBotStatus(ctx); // !botstatus + one-time notice of features that are on but not set up
setupHealth(ctx); // shutdown, crash and reconnect handling

// Register the bot features before exposing their dashboard routes.
try { setupDashboard(ctx); } catch (err) { console.warn(`[dashboard] not started: ${err.message}`); }

// ---------- message routing and !help (src/router.js) ----------

const router = setupRouter(ctx);
client.on(Events.MessageCreate, router.onMessage);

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
