<div align="center">

# 🛡️ Outpost Head Bot

**Moderation, community and server tools for [Outpost](https://outpost.unknowngamer.dev) (a Fluxer fork).**

[![check](https://github.com/xBandaku/outpost-modbot/actions/workflows/check.yml/badge.svg)](https://github.com/xBandaku/outpost-modbot/actions/workflows/check.yml)
[![version](https://img.shields.io/badge/version-1.3.0-5865f2)](CHANGELOG.md)
[![node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![tests](https://img.shields.io/badge/tests-280%20passing-57f287)](#development)

Automod with scam-link detection · numbered cases · tickets & modmail · ban appeals · leveling ·<br>
free game alerts · RSS · temporary voice rooms · web dashboard · per-server data · nightly backups

[Features](#features) · [Quick start](#quick-start) · [Commands](#commands) · [Configuration](#configuration) · [Dashboard](#dashboard) · [Data & backups](#data) · [Development](#development) · [Changelog](CHANGELOG.md)

</div>

---

<a id="features"></a>

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 🛡️ Moderation
- **Automod** for spam, mass mentions, `@everyone`, walls of text, invites, banned words, caps (new *and* edited messages)
- **Scam links**: ~22,000 known phishing domains plus offline checks for lookalikes (`dlscord.com`), bait words, punycode and raw IPs
- **Numbered cases** for every warn, timeout, mute, kick and ban
- **Punishment ladder** per server, warnings that expire
- **Raid mode**, **anti-nuke**, **alt detection**, **honeypot**
- **Mute evasion** blocked when someone leaves and rejoins
- Optional **AI review** (report-only)

</td>
<td width="50%" valign="top">

### 💬 Community
- **Leveling** with role rewards, `!rank`, `!leaderboard`
- **Starboard** and `!stars` leaderboard
- **Giveaways** and **polls**
- **Birthdays** with a 24-hour role
- **Counting** channel
- **Temporary voice rooms** and **stats channels**
- **Self-assign role menu**, welcome image card
- **LFG** posts that ping game roles

</td>
</tr>
<tr>
<td valign="top">

### 🎫 Support
- **Tickets** with categories, transcripts and reopen
- **Modmail** by DM, with internal `//` notes
- **Ban appeals** in their own thread, with reminders
- **`!report`** with evidence, sent privately to staff
- **Sticky notes** at the bottom of a channel

</td>
<td valign="top">

### ⚙️ Running it
- **Per-server settings** (`!set`) and **per-server data**
- **Web dashboard** with Outpost sign-in
- **Free game alerts**, **RSS feeds**, **game server status**
- **Weekly staff report** and **weekly digest**
- **Nightly backups** with a restore test, optional off-site copy
- **Bot owners**, `!botstatus`, crash alerts

</td>
</tr>
</table>

> [!NOTE]
> Outpost bots have no buttons or slash commands. The bot uses **reactions** as buttons (🗑️ ⏱️ 👢 🔨 on log cards, ◀️ ▶️ in `!help`),
> and `/rank` works as another way to type `!rank` (except the app's own `/kick`, `/ban`, `/nick`, `/me`).

---

<a id="quick-start"></a>

## 🚀 Quick start

### 1. Create the bot

1. In Outpost: **User settings → Applications → Create application**, and add a bot user.
2. Copy the **bot token**. Treat it like a password.
3. Invite the bot with the application's OAuth link.

### 2. Give it a role

The bot can only act on members **below** its own role. Give the **Bot** role:

> **Manage roles · Kick members · Ban members · Time out members · Manage messages · Manage channels ·
> View channel · Send messages · Embed links · Read message history · Add reactions · View activity log**
>
> For temporary voice rooms also **Move members**.

Drag **Bot** above the roles it should manage (just under Moderator), and allow **View channel** on private staff channels.

### 3. Run it

<details open>
<summary><b>🐳 Docker (the VPS)</b></summary>

```bash
cp .env.example .env      # put BOT_TOKEN in it
./start.sh                # build and start (restarts by itself after a crash or reboot)
```

| Task | Command |
|---|---|
| Stop | `./stop.sh` |
| Live logs | `docker logs -f outpost-headbot` |
| Restart after editing `config.json` / `.env` | `docker restart outpost-headbot` |
| Auto-update from GitHub | [see below](#development) |

</details>

<details>
<summary><b>🖥️ Node / pm2 (a PC)</b></summary>

```bash
npm ci
node --env-file=.env src/index.js        # or: pm2 start ecosystem.config.cjs
```

Node 22 or newer.

</details>

### 4. Set up the server

```
!setup        creates missing log channels, the Muted role, #verify and #tickets (safe to run again)
!settings     shows every setting for this server
!set <name> <value>     e.g.  !set modlog #mod-log   !set staffroles @Admin @Mods   !set verification off
```

At every start the bot checks it can post where it needs to, and posts a one-time **setup gaps** card listing
features that are on but missing something (an API key, a channel, a role).

---

<a id="commands"></a>

## 📖 Commands

`!help` lists only what you can use, one category per page (◀️ ▶️ to turn pages). `!help <command>` explains one.
Mistyped commands get a "did you mean".

<details open>
<summary><b>🛡️ Moderation</b></summary>

| Command | Needs | What it does |
|---|---|---|
| `!warn` `!warnings` `!clearwarns` `!pardon @user [n]` | Time out members | Warnings. A warning stops counting after 30 days (`!set warnexpiry 90`, `0` = never) |
| `!timeout @user 10m` `!untimeout` | Time out members | Timeouts (max 28 days) |
| `!mute @user [10m]` `!unmute` | Manage roles | The Muted role, optional duration |
| `!temprole @user <role> <2h>` `!temprole remove @user <role>` `!temproles` | Manage roles | Give any role for a while; it's taken back on time, even after a restart |
| `!kick` `!softban` | Kick / Ban members | Softban = kick and delete their last day of messages |
| `!ban @user [7d] reason` `!unban` `!tempbans` | Ban members | Permanent or timed bans; timed bans lift themselves even after a restart |
| `!history` `!case 12` `!note @user text` `!reason 12 text` | Time out members | Case records and staff-only notes |
| `!whois @user` | Time out members | One card: account and join dates, roles, active timeout/mute/ban, warnings, cases, notes, level, alt match |
| `!punishment 3 timeout 1h` `!punishments` | Manage server | The punishment ladder (default: 1h timeout at 3, kick at 5) |
| `!purge 20` | Manage messages | Bulk delete |
| `!lockdown [#ch]` `!unlock` `!slowmode 10s` `!raidmode on` | Manage channels | Lock a channel, slowmode, raid mode |
| `!lockdown all [reason]` `!unlock all` | Manage roles | Lock every public text channel at once (hidden, staff and log channels are skipped); undo restores each exactly |
| `!modsummary [days]` | Time out members | Moderation recap |
| `!remind 2h text` `!reminders` `!unremind 3` | Time out members | Personal reminders (up to 365 days) |

A moderator can't act on anyone whose highest role is equal to or above their own.

</details>

<details>
<summary><b>🎫 Support</b></summary>

| Command | Needs | What it does |
|---|---|---|
| `!report reason` (as a reply) / `!report @user reason` | everyone | Private report to staff, with the person's recent messages attached |
| `!suggest <idea>` | everyone | A numbered suggestion card in #suggestions with 👍 / 👎 voting |
| `!suggestion approve\|deny\|consider\|done <n> [note]` | Manage messages | Answer a suggestion: the card shows the status, votes and note, and the author gets a DM |
| `!tag <name>` `!tags` | everyone | Post a saved answer / list them |
| `!tag add\|edit\|remove <name> [text]` | Manage messages | Manage saved answers (line breaks kept, @everyone can't ping) |
| `!ticketpanel` `!close [reason]` | Manage messages | Ticket panel; close a ticket or modmail thread |
| `!accept [note]` `!deny [reason]` | Ban members | Decide a ban appeal (inside its thread) |
| `!sticky <text>` `!sticky remove` | Manage messages | A note kept at the bottom of the channel |
| `!verifypanel` `!honeypot` | Manage server | Post the ✅ verification panel / the honeypot warning |

</details>

<details>
<summary><b>🎉 Community</b></summary>

| Command | Needs | What it does |
|---|---|---|
| `!rank [@user]` `!leaderboard` | everyone | Levels |
| `!stars [all]` | everyone | Most starboard stars this month or all time |
| `!birthday 03-14` `!birthday remove` `!birthdays` | everyone | Birthdays: a shout-out on the day and a 24h **Birthday** role |
| `!counting` | everyone | The count in #counting (next number only, nobody twice in a row) |
| `!poll [1d] Question? \| A \| B` `!endpoll` | Manage messages | Reaction polls in #polls |
| `!giveaway 1h 1 Prize` `!gend` `!greroll` | Manage messages | Giveaways (react 🎉) |
| `!lfg <game> [players] [note]` | everyone | Looking-for-group post that pings the game's role |
| `!room name Chill zone` `!room limit 4` | room owner | Your temporary voice room |
| `!serverinfo` `!userinfo` | everyone | Info cards |
| `!freegames [upcoming]` | everyone | Games free to keep right now |
| `!status` | everyone | Game server status |

</details>

<details>
<summary><b>⚙️ Setup</b></summary>

| Command | Needs | What it does |
|---|---|---|
| `!setup` `!autosetup` | Manage server | Create what's missing / suggest settings (applies on ✅) |
| `!settings` `!set <name> <value>` `!settingslog` | Manage server | Per-server settings and who changed them |
| `!levelreward 10 Regular` `!levelreward remove 10` | Manage server | Level role rewards |
| `!tempvoice setup` | Manage server | Create the **➕ Create a room** channel |
| `!statchannels setup` / `remove` | Manage server | Member and online count channels |
| `!rolemenu` `!welcomepreview` | Manage roles / server | Default role menu; preview the welcome card |
| `!rolemenu new <title>` `add <n> <emoji> <role>` `remove <n> <emoji>` `unique <n> on` `list` `delete <n>` | Manage roles | Build your own role menus (custom emoji work; `unique` = pick one, for colour roles). Roles with mod/admin powers are refused |
| `!schedule in\|every 2h #ch text` `!schedules` `!unschedule` | Manage messages | Scheduled posts |
| `!freegames check` `!freegames stores epic steam gog` `!freegames roles` | Manage server | Free game alerts |
| `!rss add <url> [#ch]` `!rss list` `!rss remove` `!rss preset` `!rss steam <game>` | Manage server | RSS / Steam patch notes |
| `!status add <name> <a2s\|palworld\|tcp\|http> <host:port>` `!status panel` | Manage server | Game server status panel |
| `!digest` `!digest post` | Manage server | Weekly digest preview |
| `!aichat on\|off` `!aichat channels #ch` | Manage server | AI chat (needs a key) |
| `!exportdata` | server owner | DMs the server owner all the bot's data for that server |

</details>

<details>
<summary><b>👑 Bot owners only</b></summary>

| Command | What it does |
|---|---|
| `!botstatus` | Uptime, memory, version, last backup and crash, data size, API numbers, setup gaps |
| `!backup` / `!backup verify` | Back up now / restore-test the newest backup |
| `!reload` | Apply `config.json` changes without restarting |
| `!apistats` | API request queue numbers |
| `!debug` | Testing tools: `info`, `config <path>`, `perms [#ch]`, `channel <name>`, `log <type>`, `star <id>`, `modmail` |

Bot owners (`BOT_OWNER_IDS` in `.env`) outrank every server permission. With none set, these fall back to the server owner.

</details>

---

<a id="configuration"></a>

## ⚙️ Configuration

`config.json` holds the **defaults**; each server overrides them with `!set` (saved per server).
Restart, or use `!reload`, after editing `config.json`.

<details>
<summary><b>Main settings</b></summary>

| Setting | Default | What it does |
|---|---|---|
| `prefix` | `!` | Command prefix |
| `autoRole` | `true` | Give new members the Member role |
| `verification.enabled` | `true` | Members react ✅ on the `!verifypanel` panel to get Member |
| `welcome.enabled` / `channel` / `message` | `true` / `hangout` | Welcome text with `{user}` `{server}` `{count}` `{rules}` |
| `goodbye.enabled` / `channel` | `true` / `hangout` | Goodbye when someone leaves on their own (not kicks/bans) |
| `automod.spam` | 5 msgs / 5 s | Flood and repeat limits |
| `automod.maxMentions` / `maxLines` | 5 / 0 | Mentions and lines per message (`0` = no limit) |
| `automod.blockInvites` / `antiEveryone` / `dehoist` | | Invites, `@everyone` attempts, names starting with `!` |
| `automod.linkScan.*` | on | Scam-link scanning, extra blocked/allowed domains |
| `automod.bannedWords` | empty | Whole words to delete |
| `warnings.expireDays` | 30 | Days before a warning stops counting (`0` = never) |
| `ai.enabled` / `model` | `false` / `claude-haiku-5-5` | AI moderation, report-only (needs `ANTHROPIC_API_KEY`) |
| `autoDelete.commandReplySeconds` / `keep` | 10 / see file | Command replies vanish after 10 s, except listed commands |
| `channels.modLog` / `automodLog` | `logs` / `automod-log` | Log channels |
| `raid` | 8 joins / 30 s | Raid alert and automatic raid mode |

</details>

<details>
<summary><b>Features added in 1.1 – 1.3</b></summary>

| Setting | Default | What it does |
|---|---|---|
| `freeGames.enabled` / `channel` / `stores` | `true` / `free-games` / epic, steam, gog, ubisoft, ea, amazon | Free game alerts, checked every 30 min |
| `rss.maxFeeds` / `pollMinutes` | 10 / 15 | RSS limits per server |
| `aiChat.enabled` / `provider` / `model` | `false` / `anthropic` / `claude-haiku-5-5` | AI chat (needs `AI_CHAT_API_KEY`) |
| `birthdays.channel` / `role` / `hour` | #general or #hangout / `Birthday` / 9 | Birthday shout-outs |
| `counting.channel` | `counting` | The counting channel |
| `tempVoice.hub` / `name` | `➕ Create a room` / `{user}'s room` | Temporary voice rooms |
| `appeals.remindAfterHours` | 48 | Ping staff about unanswered appeals (`0` = off) |
| `summary.enabled` / `weekday` / `hour` | `true` / Monday / 9 | Weekly staff report |
| `rateLimit.globalPerSecond` | 45 | API requests per second (Outpost allows 50) |
| `slashCommands` / `commandSuggestions` | `true` / `true` | `/command` and "did you mean" |

</details>

<details>
<summary><b>Per-machine settings (<code>.env</code>)</b></summary>

These override `config.json` on one machine, so a PC and the VPS can share one config.

| Variable | What it does |
|---|---|
| `BOT_TOKEN` | The bot's token (required) |
| `BOT_OWNER_IDS` | Outpost user IDs of bot owners, comma-separated |
| `BACKUP_DIR` | Where backups go on this machine |
| `BACKUP_HOST_DIR` | Docker only: the folder on the host that backups are written to (default `./backups`) |
| `DASHBOARD_PUBLIC_URL` / `HOST` / `PORT` / `CLIENT_ID` / `CLIENT_SECRET` | Dashboard address and sign-in app |
| `ANTHROPIC_API_KEY` / `AI_CHAT_API_KEY` | AI moderation / AI chat |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | Off-site backups to an S3 bucket |

</details>

---

<a id="dashboard"></a>

## 🖥️ Web dashboard

Sign in with Outpost at **https://headbot.unknowngamer.dev** to manage servers where you have **Manage Server**. Use Settings to search, review, and save changes together. The settings audit records who made each change and groups changes from the same batch.

Use the module pages to manage welcome messages, verification, reaction roles, tickets, polls, voice hubs, levels, feeds, and other bot features. Publishing panels, posting tests, and creating channels also check the permissions needed for each action.

<details>
<summary><b>Setup and security</b></summary>

- Needs `DASHBOARD_CLIENT_SECRET` in `.env` and the redirect URI `<public URL>/auth/callback` registered on the application.
- OAuth2 with PKCE; server-side sessions; signed, HttpOnly, Secure, SameSite=Lax cookies; CSRF tokens; strict CSP; rate limits.
- Runs inside the bot on port 8787. On the VPS, Nginx Proxy Manager reaches it as `outpost-headbot:8787` (no host port).
- A second copy on a PC: `DASHBOARD_PUBLIC_URL=http://localhost:8787` and `DASHBOARD_HOST=127.0.0.1`.

</details>

---

<a id="data"></a>

## 💾 Data & backups

```
data/
├── servers/
│   ├── <serverId>/          cases, warnings, levels, settings, appeals, polls, birthdays… for one server
│   └── _left/<serverId>/    servers the bot was removed from (restored if re-added within 30 days)
├── pre-split/               the original single files from before 1.3.0, untouched
└── *.json                   data that belongs to no server (counters, next case number…)
```

- **Nightly backups** at 03:00 keep the newest 14 copies, then a **restore test** reads the backup back the way the
  bot does at startup and alerts the mod log if anything fails. `!backup verify` runs it any time.
- **Off-site copies** (off by default): any S3-compatible bucket (R2, B2, Wasabi, MinIO…) or rclone remote,
  set in `backup.offsite`.
- **Restore:** stop the bot, copy a backup's files into `data/`, start it.

**Updates:** after each restart on new code the bot posts **🚀 Updated to `abc1234`** with the new commits, plus
GitHub's latest commit and whether the bot is up to date. If GitHub stays ahead for 15 minutes it says so once.
These, crash alerts and setup notices go to `!set logbot #channel` (else the automod log). `!botstatus` shows both commits.

---

<a id="development"></a>

## 🧪 Development

```bash
npm test            # every feature, offline, against mocks
npm run lint        # ESLint
npm run check       # both (what GitHub runs on every push, on Node 22 and 24)
```

**Auto-update on the VPS:** `scripts/auto-update.sh` pulls `main` and rebuilds the container, but only for commits
whose GitHub check passed, and never with local changes. Run it from cron:

```cron
*/10 * * * * /path/to/outpost-headbot/scripts/auto-update.sh >> /path/to/outpost-headbot/logs/auto-update.log 2>&1
```

<details>
<summary><b>Project layout</b></summary>

```
src/
├── index.js            wires everything up
├── router.js           commands, permissions, paged !help
├── context.js          shared helpers (bot owners, permission checks, logging)
├── settings.js         per-server settings and what !set can change
├── jsonfile.js         storage, split per server by partitions.js
├── features/           one file per feature (moderation, support, community, voice…)
└── dashboard/          the web dashboard
test/                   one test file per feature
```

</details>

<div align="center">

---

Built for Outpost communities · see the [changelog](CHANGELOG.md) for what's new

</div>
