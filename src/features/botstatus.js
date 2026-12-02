// !botstatus: uptime, memory, version, last backup and last crash in one card (handy from a phone).
// Setup gaps: features that are switched on but can't work yet (no API key, missing channel or role).
// They're posted once to #automod-log at startup, and again only when the list changes, instead of a
// console warning on every restart.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';
import { formatRemaining } from '../automod.js';
import { scanChannelSettings } from './channelcheck.js';
import { SETTABLE } from '../settings.js';

/** What's switched on but can't work yet, for the current server's settings. */
export function setupGaps(ctx, guild, env = process.env) {
  const { config } = ctx;
  const gaps = [];
  const has = (name) => !!(name && ctx.findChannel(guild, name));
  if (config.ai?.enabled && !env.ANTHROPIC_API_KEY) gaps.push('🤖 **AI moderation** is on but `ANTHROPIC_API_KEY` isn\'t set in `.env`. Add a key, or set `ai.enabled` to `false` in config.json.');
  if (config.aiChat?.enabled && ctx.aiChat?.ready && !ctx.aiChat.ready()) gaps.push('💬 **AI chat** is on but has no API key (`AI_CHAT_API_KEY` in `.env`).');
  if (config.dashboard?.enabled && !env.DASHBOARD_CLIENT_SECRET) gaps.push('🖥️ **Dashboard** sign-in is off: `DASHBOARD_CLIENT_SECRET` isn\'t set in `.env`.');
  const off = config.backup?.offsite;
  if (off?.enabled && !(off.type === 'rclone' ? off.remote : off.bucket)) gaps.push(`☁️ **Off-site backups** are on but no ${off.type === 'rclone' ? 'rclone remote' : 'S3 bucket'} is set.`);
  if (config.freeGames?.enabled && !has(config.freeGames.channel ?? 'free-games')) gaps.push(`🎮 **Free game alerts** are on but there's no ${ctx.channelLabel(guild, config.freeGames.channel ?? 'free-games')} channel (\`${config.prefix}set freegames #channel\`).`);
  if (config.starboard?.enabled && !has(config.starboard.channel)) gaps.push(`⭐ **Starboard** is on but there's no ${ctx.channelLabel(guild, config.starboard.channel)} channel.`);
  if (config.lfg?.enabled && !has(config.lfg.channel ?? 'looking-for-group')) gaps.push(`👥 **LFG** is on but there's no #${config.lfg.channel ?? 'looking-for-group'} channel (\`${config.prefix}set lfg off\` to turn it off).`);
  if (config.counting?.enabled && !has(config.counting.channel ?? 'counting')) gaps.push(`🔢 **Counting** is on but there's no #${config.counting.channel ?? 'counting'} channel.`);
  if (config.birthdays?.enabled && !has(config.birthdays.channel ?? 'general')) gaps.push(`🎂 **Birthdays** are on but there's no #${config.birthdays.channel ?? 'general'} channel (\`${config.prefix}set birthdaychannel #channel\`).`);
  for (const [category, name] of Object.entries(config.logging?.routes ?? {})) {
    if (name && !has(name)) gaps.push(`🗂️ **${category} logs** are set to ${ctx.channelLabel(guild, name)}, but there's no such channel (\`${config.prefix}set log${category === 'applications' ? 'apps' : category} #channel\`).`);
  }
  // Stale IDs and names shared by several channels. Settings with their own check above are skipped so nothing is listed twice.
  const covered = /^(freeGames|starboard|lfg|counting|birthdays)\.channel$|^logging\.routes\./;
  const scan = scanChannelSettings(ctx, guild);
  for (const s of scan.stale) if (!covered.test(SETTABLE[s.key].path)) gaps.push(`🗑️ \`${s.key}\` points at a channel that was deleted (\`${config.prefix}set ${s.key} #channel\`).`);
  for (const a of scan.ambiguous) if (!covered.test(SETTABLE[a.key].path)) gaps.push(`⚠️ \`${a.key}\` is set to the name "${a.value}", which ${a.count} channels share. Pick one with \`${config.prefix}set ${a.key} #channel\` (or \`${config.prefix}fixchannels\`).`);
  for (const r of config.leveling?.enabled ? config.leveling.rewards ?? [] : []) {
    if (!ctx.findRole(guild, r.role)) gaps.push(`⬆️ **Level reward** at level ${r.level}: there's no role called **${r.role}**.`);
  }
  return gaps;
}

export function setupBotStatus(ctx, { env = process.env } = {}) {
  const { client, config } = ctx;
  const store = new JsonFile(join(ctx.dataDir, 'setupgaps.json'), {}); // guildId -> last posted list
  let version = '';
  try { version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version; } catch { /* unknown */ }
  const ts = (ms) => `<t:${Math.floor(ms / 1000)}:R>`;

  ctx.command({
    name: 'botstatus', category: 'Setup', perm: 'owner', usage: 'botstatus',
    description: 'uptime, memory, version, last backup, last crash and setup gaps',
    run: async ({ message, guild }) => {
      const mem = process.memoryUsage();
      const backup = ctx.lastBackup?.();
      const crash = ctx.health?.lastCrash?.();
      const gaps = setupGaps(ctx, guild, env);
      const q = ctx.api?.counts;
      await message.reply({ embeds: [ctx.card({
        kind: gaps.length ? 'update' : 'create', title: '🩺 Bot status',
        summary: `**Outpost Head Bot ${version ? `v${version}` : ''}**${ctx.deployInfo?.()?.commit ? ` · commit \`${ctx.deployInfo().commit.slice(0, 7)}\`` : ''} on Node ${process.version} (${process.platform})`,
        details: [
          `⏱️ **Up for** ${formatRemaining(process.uptime() * 1000)} (since ${ts(Date.now() - process.uptime() * 1000)})`,
          `🧠 **Memory** ${Math.round(mem.rss / 1048576)} MB (heap ${Math.round(mem.heapUsed / 1048576)} MB)`,
          `🌐 **Servers** ${ctx.guildList().length} · **commands** ${ctx.commands.size}`,
          `💾 **Last backup** ${backup ? `\`${backup}\`` : 'none yet'}${ctx.backupOffsite?.enabled ? ` · off-site ${ctx.backupOffsite.last ? ts(ctx.backupOffsite.last.at) : 'not yet'}` : ''}`,
          `💥 **Last crash** ${crash ? `${ts(crash.at)}${crash.error ? `: \`${String(crash.error).split('\n')[0].slice(0, 120)}\`` : ''}` : 'none recorded'}`,
          (() => { const sizes = ctx.serverSizes?.() ?? {}; const total = Object.values(sizes).reduce((a, b) => a + b, 0); return `🗂️ **Data** ${Math.round(total / 1024)} KB across ${Object.keys(sizes).length} server folder(s) · this server ${Math.round((sizes[guild.id] ?? 0) / 1024)} KB`; })(),
          ctx.githubLine?.() ?? null,
          q ? `📡 **API** ${q.requests} requests, ${q.limited} rate-limited, ${q.failed} failed` : null,
          gaps.length ? `\n**⚠️ Not working yet (${gaps.length})**\n${gaps.join('\n')}` : '✅ Every switched-on feature has what it needs.',
        ].filter(Boolean),
      })] });
    },
  });

  // Once per start, after servers have loaded: post the gaps if they changed since last time.
  let checked = false;
  client.on?.(Events.Ready, async () => {
    if (checked) return;
    checked = true;
    await new Promise((r) => setTimeout(r, 8000));
    for (const g of ctx.guildList()) {
      const guild = (await ctx.loaded?.(g)) ?? g;
      await ctx.withGuild(guild, async () => {
        const gaps = setupGaps(ctx, guild, env);
        const key = JSON.stringify(gaps);
        if (store.data[guild.id] === key) return; // same as last time: don't repeat it every restart
        store.data[guild.id] = key;
        store.save();
        if (!gaps.length) return;
        await ctx.log(guild, ctx.logTo(guild, 'bot', config.channels.automodLog), ctx.card({
          kind: 'update', title: '🧩 Some features are on but not set up',
          summary: 'These are switched on but can\'t work yet. This notice only comes back if the list changes.',
          details: gaps,
          footer: `${config.prefix}botstatus shows this list any time`,
        })).catch(() => {});
      }).catch(() => {});
    }
  });
}
