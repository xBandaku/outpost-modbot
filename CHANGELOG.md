# Changelog

## 1.4.0 (2026-12-31)

### New features
- **Suggestions** with voting, **tags** (saved answers) and **temporary roles**.
- **Custom role menus** and a server-wide **lockdown**.
- **Log routing:** send each kind of log to its own channel, per server.
- **Channel settings stored as IDs**, resolved by ID first, so renamed channels keep working.
- **`!fixchannels`, `!ignored`**, channel health checks and dry runs.
- **`!whois`** record card, a deploy notice with GitHub status, and a bot log channel.
- **`!debug`** command.
- Setup asks how long bot replies should stay (auto-delete picker).
- Redesigned web dashboard.

### Improvements
- Failed giveaway, poll, reminder and RSS deliveries are retried.
- Concurrent feature updates no longer run the same action twice.
- Richer log cards that explain settings changes and show channels and IDs. Update cards list the commits that changed, and setting-change cards are quieter.
- Restyled Fluxer message and activity log embeds. The dashboard uses JetBrains Mono throughout.
- `!help` closes with ❌ and deletes itself when idle.
- Redesigned README.

### Fixes
- 18 bugs from a code review across security, moderation and feeds.
- Dashboard: every Save was blocked as cross-site, and inline styles were blocked by the CSP. Settings, audit and posting flows fixed.
- `!set` role and channel lists no longer break names that contain spaces.
- Starboard fixed and respects the per-server off switch. Log channels never log themselves.
- Modmail always answers.
- Channel names never resolve to voice channels or categories. Pretty channel names match in `findChannel` and welcome templates.
- Name-only channel comparisons missed by the ID change are fixed.
- Honeypot messages are matched by channel ID.
- Empty voice rooms survived restarts, and commands in #counting were deleted.
- Quieter counting.

### Repository
- Personal names and paths removed from the repo.
- Free Games tests stabilized and CI actions updated.
- AGENTS.md rewritten around wiring and per-server config (#1).

## 1.3.0 (2026-12-01)

### Members
- **Birthdays:** `!birthday 03-14`, `!birthdays`; a shout-out on the day and a 24-hour Birthday role.
- **Counting channel:** #counting, next number only, nobody twice in a row; `!counting`.
- **`!stars [all]`:** most starboard stars this month or all time.
- **Temporary voice rooms:** join **➕ Create a room** to get your own room (`!room name`, `!room limit`).
- **Paged `!help`** with embeds and ◀️ ▶️ reactions; `!help 3`, `!help moderation`.

### Staff
- **Sticky notes:** `!sticky <text>` keeps a note at the bottom of a channel.
- **Reports with evidence:** `!report` attaches the reported person's recent messages.
- **Stats channels:** `!statchannels setup` for member and online counts.
- **`!levelreward`:** set level role rewards per server.
- **Warning expiry per server:** `!set warnexpiry 90`.
- **Rejoins** show past cases on the "Member joined" card.
- **Weekly staff report** adds busiest channels and open appeals; **appeal reminders** after 48 h.

### Owner and operations
- **Per-server data storage** in `data/servers/<id>/`, archived when the bot leaves a server and restored
  if it's added back within 30 days. `!exportdata` for server owners.
- **Bot owners** (`BOT_OWNER_IDS`) outrank every permission; `!reload`, `!backup`, `!apistats` are owner-only.
- **`!botstatus`**, a one-time **setup gaps** notice, and **crash alerts** that say why and DM the owners.
- **Backup restore test** after every nightly backup, and `!backup verify`.
- **Per-machine `.env` settings:** `BACKUP_DIR`, `DASHBOARD_PUBLIC_URL` / `HOST` / `PORT` / `CLIENT_ID`.
- **GitHub check** (lint + tests on Node 22 and 24) on every push; `scripts/auto-update.sh` for the VPS.
- ESLint (`npm run lint`, `npm run check`) and `.gitattributes` for LF line endings.

### Fixes
- Off-site backups on Windows used Git's tar, which read `C:\` as a remote host.
- `!rss add` didn't accept a plain-text `#channel`.
- Free game titles and descriptions showed HTML entities such as `&nbsp;`.
- `!lfg` could list and ping non-game roles (Muted, Member, Free Games...).
- Tests now pass on Windows (two Linux-only checks are skipped there).

## 1.2.1
Web dashboard, free game alerts, RSS, game server status, LFG, weekly digest, settings audit, `!autosetup`,
AI chat, API rate-limit queue, slash-style commands, off-site backups, Docker deployment.
