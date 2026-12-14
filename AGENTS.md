# Repository Guidelines

## Project overview
- Outpost Head Bot is a moderation/community bot for Outpost, a Fluxer fork. It uses `@fluxerjs/core`, not discord.js. Fluxer bots have no buttons or real slash commands: interactions are reaction handlers (`MessageReactionAdd`), and `/name` is plain text parsed as an alias for `!name` (names in `CLIENT_SLASH` stay reserved by the client). Compare reaction emoji after stripping the U+FE0F variation selector (`▶️` vs `▶`).
- `src/index.js` wires everything: settings, client, then each feature's `setupX(ctx)` from `src/features/`. Shared helpers are in `src/context.js`, command routing and `!help` in `src/router.js`, per-server settings in `src/settings.js`, persistence in `src/jsonfile.js` + `src/partitions.js`, and the dashboard in `src/dashboard/`.

## Wiring and per-server config (main traps)
- Feature setup order in `src/index.js` is intentional: `setupSummary` first (creates `ctx.stat`), `setupAppeals` after `setupSupport` (wraps the modmail DM handler), dashboard after features. Add a new `setupX` at the correct point, not blindly at the end.
- `config` is a Proxy backed by `AsyncLocalStorage`. `client.on` is wrapped so handlers see the event server's settings, but timers, loops and other non-event code see defaults. Wrap those with `ctx.withGuild(guildOrId, fn)`, and use `ctx.live(() => ({ ...config.section }))` for settings read later instead of snapshotting with `const cfg = config.section` during setup.
- Defaults live in `config.json`; per-server overrides are saved to `data/settings.json` by `!set` or the dashboard. Editing `config.json` needs a restart or `!reload`. Never write runtime state to `config.json` (it is read-only in Docker).
- Channel settings may be IDs or names. Resolve with `ctx.findChannel` (ID first, decorated names normalized, voice/stage/categories skipped) and compare with `ctx.isChannelRef`; store IDs for new settings. Never hard-code guild or channel IDs.
- Commands are registered with `ctx.command({ name, usage, description, category, perm, run })`; `perm` is a `PermissionFlags` bit or `'owner'`. Check access via `ctx.canUse`/`ctx.hasPerm` so bot owners (`BOT_OWNER_IDS`, `config.botOwners`) still override, and use `ctx.canAct(...)` for moderator/target hierarchy checks. Command replies auto-delete after 10s unless the command name is in `config.autoDelete.keep`.

## Data
- Durable state uses `JsonFile`. Files listed in `src/partitions.js` are split per server under `data/servers/<id>/`; a new per-server store needs a `key`, `prefix` or `field` rule there or it stays global in `data/<file>.json`.
- `data/`, `.env`, `logs/` and `backups/` are gitignored runtime state. Tests use temp dirs; don't write into the repo's `data/`.

## Development
- Node 22+. `npm ci`; `npm start` runs `node --env-file=.env src/index.js` and needs `BOT_TOKEN` in `.env`.
- `npm run lint` (ESLint), `npm test` (`node --test test/*.test.js`), `npm run check` (lint then tests). CI runs `npm run check` on Node 22 and 24, and `scripts/auto-update.sh` deploys only commits whose GitHub check passed.
- Focused test: `node --test test/router.test.js`. Tests are expected to run offline: no token, `.env` or network. Fluxer objects are plain fakes and each test gets a fresh temp data dir. Keep tests directly in `test/*.test.js` (the script's glob does not recurse); fixtures go in `test/fixtures/`. Use `TESTING.md` for live-server checks.
- There is no separate dashboard dev server or watch mode: restart the bot to exercise dashboard changes, or use `test/dashboard.test.js` offline. Dashboard sign-in needs `DASHBOARD_CLIENT_SECRET`.

## Style and commits
- ES modules with explicit `.js` on relative imports; two-space indentation, single quotes, semicolons. Features live in `src/features/<name>.js` and export `setup<Name>(ctx)` (e.g. `setupPolls`). Prefix intentionally unused args/vars with `_` (ESLint warns).
- Commit subjects are short plain sentences (no `feat:`/`fix:` prefixes), e.g. "Store channel settings as IDs, resolve channels by ID first." PRs summarize behavior, list checks run, link issues, and include screenshots for dashboard or bot-card changes.
