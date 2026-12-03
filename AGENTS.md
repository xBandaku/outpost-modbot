# Repository Guidelines

## Project Structure

Outpost Head Bot is a Node.js moderation and community bot for Fluxer. `src/index.js` starts the bot and wires its features together. Feature registration and event handlers live in `src/features/`. Shared logic lives in `src/`, including command routing in `src/router.js` and per-server settings in `src/settings.js`. Dashboard routes, views, and CSS live in `src/dashboard/`. Maintenance and deployment helpers live in `scripts/`.

## Development Commands

Use Node.js 22 or newer. CI checks Node.js 22 and 24.

- `npm ci` installs dependencies from the lockfile.
- `npm start` runs the bot locally. Copy `.env.example` to `.env` and set `BOT_TOKEN` first.
- `npm run lint` runs ESLint using `eslint.config.js`.
- `npm test` runs the offline test suite.
- `npm run check` runs lint and tests, matching the GitHub Actions check.

## Coding Style

Follow the surrounding JavaScript style. Use ES modules, explicit `.js` extensions on relative imports, two-space indentation, single quotes, and semicolons. Use camelCase for functions and variables. Follow the existing feature convention with names such as `src/features/poll.js` and `setupPolls(ctx)`. Prefix intentionally unused parameters or variables with an underscore.

## Testing

Use Node’s built-in `node:test` runner and `node:assert/strict`. Put tests in `test/<feature>.test.js` and reusable sample data in `test/fixtures/`. Stub Fluxer and external services so automated tests run offline. Add regression tests for behavior changes and run a focused file with `node --test test/router.test.js`. Use `TESTING.md` for live checks that need a Fluxer server.

## Commits and Pull Requests

Follow the history’s short, descriptive subjects, such as “Store channel settings as IDs, resolve channels by ID first.” In the pull request, summarize the behavior change, report the checks you ran, and link any related issue. Include screenshots when the change affects the dashboard or bot cards.

## Configuration

Use `config.json` for shared defaults and `.env` for local credentials such as bot tokens and API keys. Keep `.env` and the bot’s runtime `data/` directory out of commits.
