// Starts the web dashboard (see src/dashboard/). Listens inside the Docker network only; Nginx Proxy
// Manager serves it at https://headbot.unknowngamer.dev with HTTPS.
// Needs in .env: DASHBOARD_CLIENT_SECRET (from the bot's application page on Outpost).
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createDashboard } from '../dashboard/server.js';
import { createOAuth } from '../dashboard/oauth.js';

export const DASHBOARD_DEFAULTS = { enabled: false, port: 8787, host: '0.0.0.0', publicUrl: 'https://headbot.unknowngamer.dev', clientId: null };

/** A random key for signing session cookies, made once and kept in data/ (mode 600). */
export function sessionSecret(dataDir) {
  const file = join(dataDir, 'dashboard-secret.key');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  mkdirSync(dataDir, { recursive: true });
  const key = randomBytes(48).toString('base64url');
  writeFileSync(file, key, { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* best effort */ }
  return key;
}

export function setupDashboard(ctx, { env = process.env, version } = {}) {
  const cfg = { ...DASHBOARD_DEFAULTS, ...(ctx.settings?.defaults?.dashboard ?? ctx.config.dashboard ?? {}) };
  if (!cfg.enabled) return null;
  // Per-machine overrides from .env, so a PC and a VPS can share one config.json with different addresses/apps.
  if (env.DASHBOARD_PUBLIC_URL?.trim()) cfg.publicUrl = env.DASHBOARD_PUBLIC_URL.trim();
  if (env.DASHBOARD_HOST?.trim()) cfg.host = env.DASHBOARD_HOST.trim();
  if (env.DASHBOARD_PORT?.trim()) cfg.port = Number(env.DASHBOARD_PORT);
  if (env.DASHBOARD_CLIENT_ID?.trim()) cfg.clientId = env.DASHBOARD_CLIENT_ID.trim();
  const publicUrl = cfg.publicUrl.replace(/\/$/, '');
  let pkgVersion = version;
  try { pkgVersion ??= JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version; } catch { /* unknown */ }
  const oauth = createOAuth({
    clientId: cfg.clientId ?? env.DASHBOARD_CLIENT_ID ?? ctx.client.user?.id ?? null,
    clientSecret: env.DASHBOARD_CLIENT_SECRET ?? null,
    redirectUri: `${publicUrl}/auth/callback`,
    webUrl: ctx.appUrl,
    apiUrl: cfg.apiUrl ?? `${ctx.appUrl}/api/v1`,
  });
  const dash = createDashboard({ ctx, oauth, secret: sessionSecret(ctx.dataDir), publicUrl, version: pkgVersion ? `v${pkgVersion}` : '', secureCookies: publicUrl.startsWith('https:') });
  const server = createServer((req, res) => dash.handle(req, res));
  server.headersTimeout = 15e3;
  server.requestTimeout = 30e3;
  server.on('error', (err) => console.warn(`[dashboard] ${err.message}`));
  // The client id is the bot's own id; it's only known for sure after login, so fill it in then.
  ctx.client.on?.('ready', () => {
    if (!cfg.clientId && !env.DASHBOARD_CLIENT_ID && ctx.client.user?.id) Object.assign(oauth, createOAuth({ clientId: ctx.client.user.id, clientSecret: env.DASHBOARD_CLIENT_SECRET ?? null, redirectUri: `${publicUrl}/auth/callback`, webUrl: ctx.appUrl, apiUrl: cfg.apiUrl ?? `${ctx.appUrl}/api/v1` }));
  });
  server.listen(cfg.port, cfg.host, () => console.log(`[dashboard] listening on ${cfg.host}:${cfg.port} → ${publicUrl}${oauth.configured ? '' : ' (sign-in disabled: DASHBOARD_CLIENT_SECRET not set)'}`));
  ctx.dashboard = { server, dash, oauth, publicUrl };
  return ctx.dashboard;
}
