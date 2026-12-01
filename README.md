# Outpost Mod Bot

A moderation and community bot for Outpost (Fluxer).

1. **Automod** removes spam, mass mentions, `@everyone` attempts, walls of text (`automod.maxLines`),
   **scam links**, invite links to other servers, banned words and all-caps, in new *and edited* messages.
   Optional **dehoisting** (`!set dehoist on`, needs Manage nicknames) renames names that start with `!` etc. Spam, mass mentions and scam links also get a 10 minute timeout.
   **Link scanning** checks every link against a community list of ~22,000 known phishing domains
   (downloaded every 12h, cached in `data/scam-domains.json`) and also catches brand-new scams offline:
   misspelled lookalikes (`dlscord.com`, `steamcommunlty.com`), real brand names next to bait words
   (`discord-nitro-gift.com`), disguised punycode domains and links to raw IP addresses.
   Optional **AI review** (Claude Haiku 5.5) flags harmful messages for a human. All go to `#automod-log`.
2. **Staff commands** with numbered cases (see the table below). Every action is a case in `#logs`.
3. **Joins and leaves**: auto **Member** role, welcome/goodbye in `#hangout` (no goodbye for kicks
   and bans), account-age flags for new accounts, and a raid alert (8+ joins in 30s pings Moderators).
   A raid also turns on **raid mode**: 30s slowmode in `raid.slowmodeChannels` for 10 minutes, then the old
   slowmode comes back (`!raidmode on [minutes]` / `!raidmode off` by hand).
   **Alt detection**: when someone joins with a name like a member banned in the last 180 days (ignoring
   numbers, symbols and look-alike letters, e.g. `T0xicGamer_2` vs `ToxicGamer`), a 🕵️ card with
   ⏱️👢🔨 reactions goes to `#automod-log`. Nothing happens automatically.
4. **Server logging** to `#logs`: message edits and deletes (with the text), server changes from the
   activity log *with who made them*, and voice joins, leaves and moves.
5. **Self-assign roles**: `!rolemenu` posts a react-for-role menu (Twitch, YouTube, Free Games,
   Giveaways, Server Updates, Polls) and creates any missing roles.
6. **Fun**: ⭐ starboard (3 stars → `#starboard`), giveaways, `!serverinfo`, `!userinfo`.
7. **Modmail**: DM the bot and a thread opens in `#modmail` (Moderators are pinged). Staff replies
   go back to the member; lines starting with `//` stay as internal notes.
8. **Tickets**: `!ticketpanel` posts a panel with one reaction per category (🚨 Report, 📝 Appeal,
   ❓ Question by default; edit `tickets.categories`). Each ticket is a private thread named for its category,
   with its own intro and staff ping (Appeals ping Admin). One open ticket per member. Old 📩 panels still work.
   **Closing a ticket**: the member (or staff) reacts 🔒, or staff type `!close [reason]`. The member is removed
   from the thread and told, and can open a new ticket. A staff panel appears in the thread: 📜 save a
   transcript to `#modmail`, 🔓 reopen (adds the member back), ⛔ close for good (saves a transcript if
   needed, then archives). Modmail threads close straight away with a transcript, as before.
   **Log controls**: automod, AI-flag and edit cards have jump links plus reaction "buttons" (Outpost has no
   real buttons): 🗑️ delete the message, ⏱️ 1h timeout, 👢 kick, 🔨 ban. The person reacting needs that permission
   and must outrank the member.
   **Auto-delete**: the bot's command replies (and the command) disappear after 10 seconds, except
   commands listed in `autoDelete.keep`.
9. **Leveling**: 15–25 XP per message (once a minute). Level 5 gives **Trusted**. `!rank`, `!leaderboard`.
10. **Scheduled posts**: one-off or repeating announcements that survive restarts.
11. **Welcome image card** with the member's avatar (`!welcomepreview` to check it).
12. **Honeypot**: anyone (except staff) who posts in `#honeypot` is banned and their last hour of
    messages removed. `!honeypot` posts the warning. Set `honeypot.action` to `timeout` or `kick` if you prefer.
13. **Anti-nuke**: if one account deletes 3 channels or roles in 30s, or bans/kicks 5 people in 60s,
    the bot removes that account's dangerous roles and pings the Owner in `#automod-log`. It can only
    remove roles **below** the Bot role; add trusted people to `antinuke.trustedUserIds` to skip them.
14. **Verification gate** (off by default): with `verification.enabled`, new members don't get
    **Member** on join. They react ✅ on the `!verifypanel` panel to get it. Optional
    `minAccountAgeDays` refuses very new accounts. After verifying, members get a **welcome DM**
    (`verification.welcomeDM.message`; `{server}`, `{user}`, and `{#channel}` for a clickable channel link). To make it a real gate, hide your channels from
    `@everyone` and allow them for **Member**, leaving only `#verify` (and `#rules`) visible.
15. **Ban appeals**: `!ban` DMs the member the reason and how to appeal. When a banned person DMs the
    bot, a ⚖️ thread opens in `#modmail` (Moderators pinged) instead of a normal modmail. Staff chat with
    them in the thread, then `!accept [note]` unbans them or `!deny [reason]` refuses, which blocks new
    appeals for `appeals.cooldownDays` (30). Either way they're told, and a transcript is saved.
    Set `appeals.inviteUrl` to include a rejoin link when an appeal is accepted.
16. **Weekly mod summary**: every Monday at 09:00 (the PC's clock) a 📊 recap of the past 7 days goes to
    `#logs`: actions by type, most active mods, automod removals by rule, AI flags, reports, tickets, appeals,
    joins, leaves and verifications, each compared with the week before. `!modsummary [days]` shows one any
    time. Change the day/hour in `summary` (`weekday` 0 = Sunday). Counts start from this update.
17. **Nightly backups**: at 03:00 the bot copies `data/` (cases, warnings, notes, levels, tickets, appeals,
    stats) to `/srv/backups/headbot/<date>` on the VPS and keeps the newest 14. If the bot was
    down at 03:00, it catches up when it starts. A failure posts an alert in `#logs`. `!backup` makes one right
    away. To restore: `./stop.sh`, copy a backup's files into `data/`, `./start.sh`. Settings: `backup.dir`, `hour`, `keep`.
18. **Reliability**: crash and reconnect alerts in `#automod-log`, clean shutdowns in Docker.
19. **API rate limits**: every request to Outpost goes through one queue (`src/ratelimit.js`): requests to the
    same route wait their turn, the bot stays under 45 requests/second overall, and a 429 is retried after the
    server's `retry_after` plus a little random jitter (any method, since a 429 means it wasn't processed).
    Server errors are retried only for reads. Activity-log reads during a burst of leaves share one call.
    `!apistats` (Manage server) shows how many requests were made, delayed and retried.
20. **Free game alerts**: when a game goes free to keep, a card goes to `#free-games` with the store, normal
    price, end date and claim link. Sources (all free, no keys): Epic's promotions feed, GamerPower, GOG's
    catalog and Steam's store search. Checked every 30 minutes; each game is posted once per server (saved in
    `data/freegames.json`). Pick another channel with `!set freegames #deals`, ping a role with
    `!set freegamesping @Deals`, choose stores with `!freegames stores epic steam gog` (also `ubisoft`, `ea`,
    `amazon`, `itch`, `indiegala`, `other`, or `all`). Off with `!set freegameson off`.
21. **RSS feeds**: `!rss add <url> [#channel]` posts new items from any RSS/Atom feed (patch notes, Steam news,
    blogs). Uses ETag/If-Modified-Since, posts each item once, up to 10 feeds per server (`rss.maxFeeds`).
    Links into the VPS's own network are refused.
22. **AI chat** (off): with an API key, the bot answers when @mentioned or in channels you pick
    (`!aichat on`, `!aichat channels #ask-the-bot`). Anthropic or any OpenAI-compatible URL (`aiChat.provider`,
    `aiChat.baseUrl`, `aiChat.model`). Needs `AI_CHAT_API_KEY` in `.env` and costs money per reply, so there is
    a 20 s per-person cooldown and a 200 replies/day cap per server. Replies can't ping anyone.
23. **Slash-style commands**: Outpost has no bot slash commands, so `/rank`, `/freegames` etc. work as
    another way to type `!rank` (except the app's own `/kick`, `/ban`, `/nick`, `/me`, `/shrug`...).
    Mistyped commands get a "did you mean"; `!help <command>` explains one command.

Chat logs (edits/deletes) go to `#message-log`; server changes go to `#logs`.

Owner, Admin, Moderator and Bot roles are never touched by automod. `!help` lists only the
commands the person asking can use.

## Using it on any server

The bot works on any Outpost server, and on several at once. `config.json` holds the **defaults**;
each server changes its own settings with commands, saved in `data/settings.json`.

1. Invite the bot and give its role the permissions listed under Setup, above the roles it manages.
2. Run **`!setup`** (Manage server). It creates whatever is missing and never changes what exists:
   the staff log channels (in a private *Moderation* category), the **Muted** role blocked from talking
   in every channel, and `#verify` / `#tickets` with their panels when those features are on. Safe to run again.
3. Run **`!settings`** to see everything, and **`!set <name> <value>`** to change it for this server:
   `!set modlog #mod-log`, `!set staffroles @Admin @Mods`, `!set modrole @Helpers`, `!set verification off`,
   `!set prefix ?`. `!set <name> reset` goes back to the default.
4. At every start the bot checks it can post in the channels it uses, and warns in the automod log if not.

Modmail: if someone shares several servers with the bot, it asks which server's staff they want.
Ban appeals go to the server that banned them.

## Commands

| Command | Who | What |
|---|---|---|
| `!help`, `!serverinfo`, `!userinfo [@user]` | everyone | info |
| `!remind 2h text`, `!reminders`, `!unremind 3` | Time out members (Admin, Moderator) | personal reminders, posted back in the same channel with a link to where you set them (DM if the channel is gone). Up to 365 days and 10 each; survive restarts |
| `!modsummary [days]` | Time out members (Admin, Moderator) | moderation recap for the last 7 (up to 60) days |
| `!report reason` (as a reply), `!report @user reason` | everyone | private report to staff: the command is deleted at once, the reporter is thanked by DM, and a 🚩 card with a jump link and 🗑️⏱️👢🔨 reactions goes to `#automod-log`. One report per minute per person |
| `!warn`, `!warnings`, `!clearwarns`, `!timeout`, `!untimeout`, `!history`, `!case` | Time out members (Admin, Moderator) | warnings, timeouts, case records |
| `!note @user text`, `!reason 12 new reason` | Time out members (Admin, Moderator) | staff-only note on a record (no punishment, not sent to them); fix a case's reason. Editing someone else's case needs Manage server; old reasons are kept and shown in `!case` |
| `!mute @user [10m]`, `!unmute` | Manage roles (Admin) | Muted role, optional duration |
| `!kick` | Kick members (Admin, Moderator) | kick |
| `!softban @user reason` | Ban members | kick and delete their last day of messages; they can rejoin |
| `!pardon @user [n] reason`, `!punishments` | Time out members | remove latest warnings; show the punishment ladder |
| `!settings`, `!set <name> <value>`, `!setup`, `!punishment` | Manage server | this server's settings, first-time setup, punishment ladder |
| `!accept [note]`, `!deny [reason]` | Ban members (Admin) | decide a ban appeal (inside its thread) |
| `!ban @user [7d] reason`, `!unban`, `!tempbans` | Ban members (Admin) | ban, permanently or for a time (s/m/h/d, up to 365d). Temporary bans lift themselves, even after a restart or if the PC was off, and the member is DMed (with `appeals.inviteUrl` if set). `!tempbans` lists running ones; `!unban` or an accepted appeal cancels the timer |
| `!purge 20` | Manage messages (Admin, Moderator) | bulk delete |
| `!poll [1d] Question? \| A \| B`, `!endpoll [id]` | Manage messages | reaction poll in `#polls` (pings **Polls**). No options = 👍/👎; up to 10 options; one vote each (a new vote moves yours). Ends on time or with `!endpoll`, then shows bars, % and the winner. Survives restarts |
| `!giveaway 1h 1 Prize`, `!gend id`, `!greroll id` | Manage messages | giveaways (react 🎉 to enter) |
| `!rolemenu` | Manage roles | post the role menu in the current channel |
| `!rank [@user]`, `!leaderboard` | everyone | levels |
| `!ticketpanel`, `!close` | Manage messages | ticket panel / close a ticket or modmail thread |
| `!schedule in\|every 2h #channel text`, `!schedules`, `!unschedule 3` | Manage messages | scheduled posts |
| `!lockdown [#channel]`, `!unlock`, `!slowmode 10s` | Manage channels | lock a channel, slowmode |
| `!raidmode on [minutes]`, `!raidmode off` | Manage channels | slowmode on the busy channels during a raid |
| `!verifypanel` | Manage server | post the ✅ verification panel in the current channel |
| `!backup` | Manage server | back up the bot's data now |
| `!welcomepreview`, `!reload` | Manage server | preview the welcome card, reload `config.json` |
| `!help [command]` | everyone | all commands you can use, or details for one |
| `!freegames` | everyone | games free to keep right now |
| `!freegames check`, `!freegames stores ...` | Manage server | post new free games now; choose stores |
| `!rss add <url> [#channel]`, `!rss list`, `!rss remove <id>`, `!rss check` | Manage server | RSS/Atom feeds |
| `!aichat on\|off\|status`, `!aichat channels #ch` | Manage server | AI chat replies (needs a key) |
| `!autosetup` | Manage server | suggests settings from your channels, roles and size; applies only after you react ✅ |
| `!apistats` | Manage server | API request queue and cache stats |
| `!freegames upcoming`, `!freegames roles` | everyone / Manage server | next Epic freebies; post the per-store ping-role menu (react to get pinged for that store) |
| `!rss presets`, `!rss preset palworld ark [#ch]`, `!rss steam <game> [#ch]`, `!rss rename <id> <name>` | Manage server | Steam patch-notes feeds in one command |
| `!status`, `!status add <name> <a2s\|palworld\|tcp\|http> <host:port>`, `!status remove <id>`, `!status panel [#ch]` | everyone / Manage server | game server status; the panel in `#server-status` edits itself every 2 minutes |
| `!lfg <game> [players] [note]` | everyone | looking-for-group post in the `#looking-for-group` forum, pinging the game's role (10 min cooldown) |
| `!digest`, `!digest post` | Manage server | preview / post the weekly digest (auto every Sunday 18:00) |
| `!settingslog [count]` | Manage server | who changed which setting, from where (`!set`, `!autosetup`, dashboard...) |

A moderator can't act on anyone whose highest role is the same as or above their own.

**Mute evasion:** leaving and rejoining doesn't escape a punishment. If a muted member (by `!mute` or a
Muted role given by hand) or a timed-out member leaves, the bot gives the Muted role back / re-applies the rest
of the timeout when they rejoin, and posts "🔁 Mute evasion blocked" in `#automod-log`. Punishments that ran
out while they were away are not re-applied.

**Punishment ladder** (like Vortex's strikes): warnings add up, and each server decides what happens at
each count with `!punishment <warnings> <timeout|mute|kick|ban|none> [duration]`, e.g.
`!punishment 2 mute 1h`, `!punishment 4 ban 7d`, `!punishment 6 ban`. `!punishments` shows the ladder.
The default is a 1 hour timeout at **3** and a kick at **5**. `!pardon @user [n] reason` removes someone's
latest warnings. A warning stops counting after **30 days** (`warnings.expireDays`, `0` = never) but stays
on record: `!warnings` shows it crossed out as expired.

## Web dashboard (1.2.0)

`https://headbot.unknowngamer.dev`: sign in with Outpost (OAuth2: code + PKCE + client secret, scopes
`identify guilds`). You see every server where you have **Manage Server** (or Administrator/owner) and the bot is
a member; the bot re-checks that permission itself every minute. Tabs: overview, all `!set` settings (edit and reset),
free games (stores, ping roles, check now, history with jump links), RSS feeds (add/remove, Steam presets), game
server status, AI chat, weekly digest, cases, bot logs and the settings audit. Every edit is in the settings audit
and the mod log as "via dashboard".

* Runs inside the bot (port 8787) with no host port; Nginx Proxy Manager reaches it on its docker network as
  `outpost-headbot:8787`. Sessions are server-side; the cookie is signed (key in `data/dashboard-secret.key`,
  never backed up off-site), HttpOnly, Secure, SameSite=Lax; every form has a CSRF token; strict CSP; rate limited
  (240 requests/min per IP, 40 changes/min per user, 15 sign-ins/10 min per IP, heavy actions 3/min per server).
* Needs `DASHBOARD_CLIENT_SECRET` in `.env` and the redirect URI `https://headbot.unknowngamer.dev/auth/callback`
  registered on the bot's application page. Without the secret the page says sign-in isn't set up.
* `config.json` → `dashboard`: `enabled`, `port`, `publicUrl`, `clientId`.
* Running a second copy somewhere else (e.g. on a PC)? Override per machine in `.env` with `DASHBOARD_PUBLIC_URL`
  (e.g. `http://localhost:8787`), `DASHBOARD_HOST` (`127.0.0.1` keeps it on that computer), `DASHBOARD_PORT` and
  `DASHBOARD_CLIENT_ID`, and register `<DASHBOARD_PUBLIC_URL>/auth/callback` on that bot's application.

## Off-VPS backups (1.2.0)

After the nightly local backup, `backup.offsite` (off by default) packs it into `headbot-data-<date>.tar.gz` and
uploads it, keeping the newest `keep` copies there (only files with that name pattern are ever deleted):

* `"type": "s3"`: any S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, Wasabi, MinIO). Set `endpoint`,
  `bucket`, `region` (`auto` for R2), `prefix`; keys in `.env` as `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`.
* `"type": "rclone"`: any rclone remote. Put `rclone.conf` in `./rclone/` (mounted read-only) and set
  `"remote": "name:bucket/path"`.

`!backup` also makes the off-site copy and reports where it went; a failed upload is posted to the mod log.

## Setup

### 1. Create the bot account in Outpost

1. In Outpost, open **User settings → Developer → Applications → Create application**.
2. Name it (for example "Outpost Guard") and add a bot user to it.
3. Copy the **bot token**. Treat it like a password: anyone with it controls the bot.
4. Use the application's invite/OAuth link to add the bot to **Test Server**.

### 2. Give the bot a role it can use

The bot can only act on members whose roles sit **below** its own role, and it needs these
permissions: **Manage roles, Kick members, Ban members, Time out members, Manage messages,
View channel, Send messages, Embed links**.

In Test Server:

1. Give the bot the **Bot** role.
2. Turn those permissions on for the **Bot** role.
3. Drag **Bot** above **Trusted** in the role list (just under Moderator). Right now Bot is at
   the bottom, where it can't moderate anyone or give out the Member role.
4. `#logs` and `#automod-log` are in the private Mod/Admin category. Add a **Bot** override there
   that allows **View channel**, the same way Admin and Moderator have one.

### 3. Run it (Docker on the VPS)

The bot runs as the Docker container `outpost-headbot` in `/path/to/outpost-headbot`.
`.env` (mode 600) holds `BOT_TOKEN`; `data/` and `config.json` are mounted into the container.

| Task | Command |
|---|---|
| Start / rebuild after an update | `./start.sh` |
| Stop | `./stop.sh` |
| Status | `docker ps --filter name=outpost-headbot` |
| Live logs | `docker logs -f outpost-headbot` |
| Restart after editing `config.json` or `.env` | `docker restart outpost-headbot` |

It restarts by itself after a crash or a reboot (`restart: unless-stopped`).
To run it without Docker for development: Node 22+, `npm ci`, `node --env-file=.env src/index.js`.

## Settings (`config.json`)

| Setting | Default | What it does |
|---|---|---|
| `prefix` | `!` | Command prefix |
| `autoRole` | `true` | Give new members the Member role |
| `welcome.enabled` | `true` | Post a welcome message when someone joins |
| `welcome.channel` / `rulesChannel` | `hangout` / `rules` | Where the welcome goes, and which channel `{rules}` links to |
| `welcome.message` | see file | Text with `{user}`, `{username}`, `{server}`, `{count}`, `{rules}` |
| `goodbye.enabled` / `channel` | `true` / `hangout` | Post a goodbye when someone leaves on their own. Kicks and bans are skipped (manual kicks need the Bot role's "View activity log" permission) |
| `goodbye.message` | see file | Text with `{username}`, `{server}`, `{count}` |
| `automod.spam` | 5 msgs / 5 s, 3 repeats | Flood and repeat limits, and the timeout length |
| `automod.maxMentions` | 5 | Most people/roles one message may mention |
| `automod.blockInvites` | `true` | Delete invite links to other servers |
| `automod.allowedInviteHosts` | Outpost | Invite links that are always allowed |
| `automod.capsPercent` / `capsMinLength` | 80% / 15 letters | All-caps filter |
| `automod.linkScan.enabled` / `timeout` | `true` / `true` | Scam link scanning, and whether the sender is also timed out |
| `automod.linkScan.blockedDomains` / `allowedDomains` | your lists | Extra domains to always block / never flag (if a real site gets caught, add it here) |
| `automod.linkScan.listUrl` | community list | Where the known-scam list is downloaded from (`null` = offline checks only) |
| `automod.bannedWords` | empty | Words or phrases to delete (whole words only) |
| `warnings.timeoutAt` / `kickAt` | 3 / 5 | Automatic penalties for repeat warnings |
| `warnings.expireDays` | 30 | Days before a warning stops counting toward penalties (`0` = never) |
| `ai.enabled` | `true` | AI moderation (needs `ANTHROPIC_API_KEY` in `.env`). Report-only: flags go to `#automod-log`, nothing is deleted |
| `ai.model` | `claude-haiku-5-5` | Claude model that reviews messages |
| `ai.reportMinSeverity` | `low` | Lowest severity to report (`low`, `medium`, `high`) |
| `ai.minLength` | 4 | Shorter messages (and ones with no letters) are never sent to the AI |
| `ai.maxChecksPerDay` | 5000 | Hard daily cap on AI checks, to keep costs predictable |
| `autoDelete.commandReplySeconds` | 10 | Delete command replies after this many seconds (`0` turns it off) |
| `autoDelete.deleteCommand` / `keep` | `true` / see file | Also delete the `!command` message; commands whose replies are kept |
| `autoDelete.actionNoticeSeconds` | 15 | How long "✅ banned…" notices from log reactions stay |
| `channels.modLog` / `automodLog` | `logs` / `automod-log` | Channel names for the logs |

Restart the bot after changing settings. Warnings are saved in `data/warnings.json`.


More settings added in 1.1:

| Setting | Default | What it does |
|---|---|---|
| `rateLimit.globalPerSecond` | 45 | Most API requests per second (Outpost allows 50) |
| `rateLimit.maxRetries` / `jitterMs` | 4 / 250 | 429 retries, and the random extra wait added to each |
| `slashCommands` | `true` | Also accept `/command` for bot commands |
| `commandSuggestions` | `true` | "Did you mean" for mistyped commands |
| `freeGames.enabled` / `channel` / `stores` | `true` / `free-games` / epic, steam, gog, ubisoft, ea, amazon | Free game alerts |
| `freeGames.pollMinutes` / `maxPerCheck` | 30 / 5 | How often to check; most cards per server per check |
| `rss.maxFeeds` / `pollMinutes` / `maxPostsPerPoll` | 10 / 15 / 5 | RSS limits per server |
| `rss.blockedHosts` | `[]` | Extra hosts feeds may not point at (the Outpost host and private networks are always blocked) |
| `aiChat.enabled` | `false` | AI chat; turn on per server with `!aichat on` once `AI_CHAT_API_KEY` is set |
| `aiChat.provider` / `model` / `baseUrl` | `anthropic` / `claude-haiku-5-5` / none | `openai` + `baseUrl` for any OpenAI-compatible API |
| `aiChat.cooldownSeconds` / `maxRepliesPerDay` | 20 / 200 | Cost and spam limits |

## Community extras and staff tools

| Command | Who | What it does |
|---|---|---|
| `!birthday 03-14` / `!birthday 14 March` / `!birthday remove` | everyone | Saves your birthday (day only, never the year). On the day the bot posts a shout-out in `birthdays.channel` (default: #general, then #hangout) and gives the **Birthday** role for 24 hours if that role exists |
| `!birthdays` | everyone | The next 10 birthdays |
| `!counting` | everyone | Where the count is in #counting, and the record. In #counting every message must be the next number and nobody counts twice in a row; wrong ones are deleted (the bot needs Manage Messages there). Create a #counting channel to start |
| `!stars [all]` | everyone | Whose posts got the most starboard stars this month (or all time) |
| `!levelreward 10 Regular` / `remove 10` | Manage Server | Which role each level unlocks, per server. No argument lists them |
| `!botstatus` | bot owners | Uptime, memory, version, last backup, last crash, data size per server, API numbers, and features that are on but not set up |
| `!room name Chill zone` / `!room limit 4` | room owner | Rename your temporary voice room, or cap how many can join (0 = no cap) |
| `!tempvoice setup` | Manage Server | Creates **➕ Create a room**: joining it makes you your own voice room (deleted once empty). Needs Manage Channels + Move Members |
| `!statchannels setup` / `remove` | Manage Server | A **📊 Server Stats** category whose locked voice channels show member and online counts (every 10 min) |
| `!sticky <text>` / `!sticky remove` | Manage Messages | Keeps a note at the bottom of this channel; it's re-posted a few seconds after people stop talking |
| `!exportdata` | server owner | DMs the server owner every data file the bot keeps for that server |
| `!backup verify` | bot owners | Restore test of the newest backup in a temporary folder (also runs after every nightly backup) |

`!report` now also attaches the reported person's last few messages in that channel, so staff don't have to scroll.

* **Warnings expire** after `warnings.expireDays` (30 by default): `!set warnexpiry 90` per server, `0` = never.
* **Rejoins:** the "Member joined" card shows someone's past cases (counts, the last one, and `!history`).
* **Weekly staff report** (Mondays 9:00, `!set staffreport off` / `!set staffreportchannel #channel`): cases by type,
  most active moderators, automod hits, the 5 busiest channels and open ban appeals.
* **Appeal reminders:** an appeal with no staff reply for `appeals.remindAfterHours` (48) gets one ping to the
  modmail role in its thread; a staff reply restarts the clock. `!set appealreminder 0` turns it off.
* **Setup gaps:** at startup the bot posts one card to #automod-log listing features that are switched on but
  can't work (no API key, missing channel or role). It only posts again when that list changes.
* **Crashes:** after a crash the bot posts what killed it to #automod-log and DMs the bot owners.

## Per-server data (1.3.0)

Each server's data lives in its own folder, `data/servers/<serverId>/` (cases, warnings, levels, settings,
appeals, polls, birthdays...). Data that belongs to no server (counters, the next case number) stays in `data/`.

* **First start on 1.3.0:** each old single file is copied to `data/pre-split/` untouched, then split.
* **Bot removed from a server:** its folder moves to `data/servers/_left/<serverId>/` and is restored if the bot is
  added back within 30 days. After that it's deleted.
* Backups include every server folder, and the restore test reads them back the way the bot does at startup.
* The storage rules are one list in `src/partitions.js`; features still use one `store.data` object.

## Checks and auto-update

* `npm run lint` (ESLint) and `npm run check` (lint + tests). GitHub runs `check` on every push
  (`.github/workflows/check.yml`, Node 22 and 24).
* **VPS:** `scripts/auto-update.sh` pulls `main` and rebuilds the container, but only when GitHub's check passed
  for that commit (needs the `gh` CLI signed in; or `AUTO_UPDATE_SKIP_CHECKS=1`). It stops if the repo has
  local changes. Run it from cron every 10 minutes:
  `*/10 * * * * /path/to/outpost-headbot/scripts/auto-update.sh >> /path/to/outpost-headbot/logs/auto-update.log 2>&1`

## Per-machine settings (`.env`)

These override `config.json` on one machine, so a PC and the VPS can share the same config:

| Variable | What it does |
|---|---|
| `BOT_OWNER_IDS` | Outpost user IDs, comma-separated. Bot owners outrank every server permission: any command on any server, any member regardless of role order (not the server owner), skipped by automod, every server on the dashboard. Only they can use `!reload`, `!backup` and `!apistats`; with none set, those fall back to the server owner |
| `BACKUP_DIR` | Where nightly backups go on this machine, instead of `backup.dir` |
| `DASHBOARD_PUBLIC_URL` / `DASHBOARD_HOST` / `DASHBOARD_PORT` / `DASHBOARD_CLIENT_ID` | See [Web dashboard](#web-dashboard-120) |

`!help` shows one category per page as an embed; the person who asked turns pages with the ◀️ ▶️ reactions
(Outpost has no message buttons). `!help 3` opens page 3, `!help moderation` that category, `!help warn` one command.

## Tests

```
npm test        # = node --test test/*.test.js
```

Runs every feature offline against mocks, without connecting to Outpost.
