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
   real buttons): 🗑️ delete the message, ⏱️ 1h timeout, 👢 kick, 🔨 ban. The reactor needs that permission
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
    stats) to `OneDrive\Backups\outpost-modbot\<date>` and keeps the newest 14. If the PC was off, it catches
    up when the bot starts. A failure posts an alert in `#logs`. `!backup` makes one right away. To restore:
    `pm2 stop modbot`, copy a backup's files into `data/`, `pm2 start modbot`. Settings: `backup.dir`
    (default OneDrive), `hour`, `keep`.
18. **Reliability**: crash and reconnect alerts in `#automod-log`, clean shutdowns under pm2.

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

### 3. Run it

Needs Node.js 22 or newer.

```powershell
npm install
copy .env.example .env
notepad .env
npm start
```

In `.env`, replace `paste-your-bot-token-here` with the token. You should see
`Logged in as <bot name>. Watching 1 server(s).` Type `!help` in Outpost to check.

### 4. Keep it running

The bot runs under **pm2**, using the settings in `ecosystem.config.cjs`. pm2 restarts it if it
crashes, and a Windows Task Scheduler task called **PM2 Resurrect** runs `pm2 resurrect` 30
seconds after you log in, so it comes back after a reboot.

| Task | Command |
|---|---|
| Status | `pm2 ls` |
| Live logs | `pm2 logs modbot` |
| Restart (after editing `config.json` or `.env`) | `pm2 restart modbot` |
| Stop | `pm2 stop modbot` |
| Start from scratch | `pm2 start ecosystem.config.cjs` then `pm2 save` |

Logs are also written to `logs/out.log` and `logs/error.log`.

The bot only runs while your PC is on and you're logged in. For 24/7 uptime, run it on the same
server as Outpost instead.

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

## Tests

```powershell
npm test
```

Runs the automod rules and the warning store offline, without connecting to Outpost.
