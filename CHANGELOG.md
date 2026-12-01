# Changelog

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
