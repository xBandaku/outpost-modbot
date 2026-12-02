// Deploy notice: after a restart on new code, post "🚀 Updated to abc1234" with the new commits to each
// server's automod log, so it's obvious when a fix is live. The commit comes from the hosting panel's
// environment (GIT_COMMIT etc.) or from git in the bot's folder; without either, the version is used.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { promisify } from 'node:util';
import { Events } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';

const run = promisify(execFile);
const ENV_KEYS = ['GIT_COMMIT', 'SOURCE_COMMIT', 'COMMIT_SHA', 'GIT_SHA', 'RENDER_GIT_COMMIT', 'RAILWAY_GIT_COMMIT_SHA', 'HEROKU_SLUG_COMMIT'];

/** { commit, subject, version } for the code that's running now. */
export async function currentDeploy({ root, env = process.env, exec = run } = {}) {
  let version = null;
  try { version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version; } catch { /* unknown */ }
  const fromEnv = ENV_KEYS.map((k) => env[k]).find((v) => /^[0-9a-f]{7,40}$/i.test(v ?? ''));
  let commit = fromEnv ?? null;
  let subject = null;
  try {
    const { stdout } = await exec('git', ['log', '-1', '--format=%H%n%s', ...(commit ? [commit] : [])], { cwd: root, timeout: 5000 });
    const [hash, ...rest] = stdout.trim().split('\n');
    commit = commit ?? hash;
    subject = rest.join(' ') || null;
  } catch { /* no git in this deployment */ }
  return { commit, subject, version };
}

/**
 * What a commit message says changed: its bullet lines (wrapped lines joined), else its first paragraph.
 * The Co-Authored-By trailer is dropped; at most `maxLines` lines, each cut at `maxLen`.
 */
export function changeLines(body, { maxLines = 6, maxLen = 160 } = {}) {
  const paragraphs = String(body ?? '').replace(/\r/g, '').split(/\n\s*\n/)
    .map((p) => p.split('\n').filter((l) => !/^co-authored-by:/i.test(l.trim())).join('\n')).filter((p) => p.trim());
  const text = paragraphs.join('\n');
  const hasBullets = /^\s*[-*]\s/m.test(text);
  let lines;
  if (hasBullets) {
    lines = [];
    for (const raw of text.split('\n')) {
      if (!raw.trim()) continue;
      if (/^\s*[-*]\s/.test(raw)) lines.push(raw.replace(/^\s*[-*]\s+/, '').trim());
      else if (lines.length && /^\s+\S/.test(raw)) lines[lines.length - 1] += ` ${raw.trim()}`; // a wrapped bullet
      // anything else is a label such as "Security" or an intro line: skipped
    }
  } else {
    // Prose: one line per sentence.
    lines = paragraphs[0] ? paragraphs[0].split('\n').map((l) => l.trim()).join(' ').split(/(?<=[.!?])\s+/) : [];
  }
  return lines.slice(0, maxLines).map((l) => (l.length > maxLen ? `${l.slice(0, maxLen - 1).trimEnd()}…` : l));
}

/** "• `abc1234` **Subject**" with that commit's changes underneath; cut at a whole commit when too long. */
export function commitList(commits, max = 2800) {
  let text = '';
  for (const c of commits) {
    const block = `• \`${c.hash}\` **${c.subject}**${c.changes.map((l) => `\n   ◦ ${l}`).join('')}`;
    if (text.length + block.length + 1 > max) return text ? `${text}\n…` : block.slice(0, max);
    text += `${text ? '\n' : ''}${block}`;
  }
  return text;
}

/**
 * Commits between two versions, newest first, as [{ hash, subject, changes: [string] }], or [] when git can't tell.
 * Merge commits are skipped: they only say "Merge branch", while the commits behind them say what changed.
 */
export async function commitsBetween(root, from, to, { exec = run, max = 10 } = {}) {
  if (!from || !to || from === to) return [];
  try {
    const { stdout } = await exec('git', ['log', '--no-merges', '--format=%h%x1f%s%x1f%b%x1e', `-${max + 1}`, `${from}..${to}`], { cwd: root, timeout: 5000 });
    if (!stdout.includes('\x1e')) { // plain "abc1234 subject" lines
      return stdout.trim().split('\n').filter(Boolean).map((l) => ({ hash: l.slice(0, 7), subject: l.slice(8), changes: [] }));
    }
    return stdout.split('\x1e').map((r) => r.replace(/^\s*\n/, '')).filter((r) => r.trim()).map((r) => {
      const [hash, subject, body] = r.split('\x1f');
      return { hash: hash.trim(), subject: (subject ?? '').trim(), changes: changeLines(body) };
    });
  } catch {
    return []; // the old commit isn't known here (history rewritten, shallow clone)
  }
}

/** "owner/repo" from config (deploy.repo), else from the git remote, else null. */
export async function repoOf(root, configured, { exec = run } = {}) {
  if (configured && /^[\w.-]+\/[\w.-]+$/.test(configured)) return configured;
  try {
    const { stdout } = await exec('git', ['remote', 'get-url', 'origin'], { cwd: root, timeout: 5000 });
    return /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\s*$/.exec(stdout.trim())?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * The latest commit on GitHub's branch, and how far the running commit is behind it.
 * Returns { sha, subject, behind } (behind = commits GitHub has that the bot doesn't; null if unknown) or null.
 */
export async function githubStatus(repo, branch, running, { fetchFn = fetch, timeoutMs = 8000 } = {}) {
  if (!repo) return null;
  const get = async (path) => {
    const r = await fetchFn(`https://api.github.com/repos/${repo}/${path}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'outpost-headbot' }, signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    return r.json();
  };
  try {
    const head = await get(`commits/${encodeURIComponent(branch)}`);
    const out = { sha: head.sha, subject: String(head.commit?.message ?? '').split('\n')[0] || null, behind: null };
    if (running && running === head.sha) out.behind = 0;
    else if (running) {
      try { out.behind = (await get(`compare/${running}...${head.sha}`)).ahead_by ?? null; } catch { out.behind = null; }
    }
    return out;
  } catch {
    return null; // offline, rate-limited or private repo: just leave it out
  }
}

export function setupDeployNotice(ctx, { root = dirname(ctx.dataDir), exec = run, env = process.env, fetchFn = fetch } = {}) {
  const { client, config } = ctx;
  const store = new JsonFile(join(ctx.dataDir, 'deploy.json'), { commit: null, version: null, at: null, warnedBehind: null });
  let info = null;
  let gh = null; // latest GitHub status
  let repo;
  ctx.deployInfo = () => info;
  ctx.githubInfo = () => gh;
  const branch = () => config.deploy?.branch ?? 'main';
  /** The bot-log channel (logging.routes.bot), else the automod log. */
  const botLog = (guild) => ctx.logTo(guild, 'bot', config.channels.automodLog);
  const post = async (card) => {
    for (const guild of ctx.guildList()) await ctx.withGuild(guild, () => ctx.log(guild, botLog(guild), card)).catch(() => {});
  };
  /** "GitHub main `abc1234`: up to date" / "3 commits behind" / null. */
  const ghLine = () => {
    if (!gh) return null;
    const state = gh.behind === 0 ? '✅ the bot is up to date' : gh.behind ? `⏳ the bot is **${gh.behind}** commit${gh.behind === 1 ? '' : 's'} behind` : '❔ can\'t tell how far behind';
    return `🐙 **GitHub ${branch()}:** \`${gh.sha.slice(0, 7)}\`${gh.subject ? ` ${gh.subject}` : ''} · ${state}`;
  };
  ctx.githubLine = ghLine;

  async function refreshGithub() {
    repo ??= await repoOf(root, config.deploy?.repo, { exec });
    gh = await githubStatus(repo, branch(), info?.commit, { fetchFn });
    return gh;
  }

  async function check() {
    info = await currentDeploy({ root, env, exec });
    await refreshGithub();
    const prev = { commit: store.data.commit, version: store.data.version };
    const changed = (info.commit && info.commit !== prev.commit) || (!info.commit && info.version !== prev.version);
    console.log(`[deploy] running ${info.commit ? info.commit.slice(0, 7) : 'unknown commit'}${info.version ? ` (v${info.version})` : ''}${changed ? ' (new)' : ''}${gh ? `; GitHub ${branch()} ${gh.sha.slice(0, 7)}${gh.behind ? `, ${gh.behind} behind` : ''}` : ''}`);
    if (!changed) return null;
    const first = !prev.commit && !prev.version;
    const commits = first ? [] : await commitsBetween(root, prev.commit, info.commit, { exec });
    store.data = { ...store.data, commit: info.commit, version: info.version, at: Date.now() };
    store.save();
    if (first) return null; // first start with this feature: nothing to compare with
    const short = info.commit ? info.commit.slice(0, 7) : null;
    const more = commits.length > 10;
    const card = ctx.card({
      kind: 'create', title: `🚀 Updated to ${short ? `\`${short}\`` : `v${info.version}`}`,
      summary: `${info.subject ? `**${info.subject}**` : 'The bot restarted on new code.'}${info.version && info.version !== prev.version ? `\nVersion **${prev.version ?? '?'} → ${info.version}**` : ''}`,
      details: [
        commits.length ? `**New since \`${String(prev.commit ?? '').slice(0, 7) || '?'}\`:**\n${commitList(commits.slice(0, 10), 2800)}${more ? '\n…and more' : ''}` : null,
        ghLine(),
      ].filter(Boolean),
      footer: 'Posted once after each update',
    });
    await post(card);
    return card;
  }
  ctx.deployCheck = check;

  /** Every 10 minutes: if GitHub stays ahead of the running bot, say so once per GitHub commit. */
  let behindSince = null;
  async function watch(now = Date.now()) {
    if (!info) return null;
    await refreshGithub();
    if (!gh?.behind) { behindSince = null; return null; }
    behindSince ??= now;
    if (now - behindSince < 15 * 60e3 || store.data.warnedBehind === gh.sha) return null;
    store.data.warnedBehind = gh.sha;
    store.save();
    const card = ctx.card({
      kind: 'update', title: '⏳ GitHub has newer code than the bot',
      summary: `GitHub ${branch()} is at \`${gh.sha.slice(0, 7)}\`${gh.subject ? ` (**${gh.subject}**)` : ''}, but the bot is still running \`${info.commit?.slice(0, 7) ?? '?'}\`: **${gh.behind}** commit${gh.behind === 1 ? '' : 's'} behind for 15+ minutes.`,
      details: ['The host\'s auto-pull may have stalled. Redeploy it from the hosting panel.'],
    });
    await post(card);
    return card;
  }
  ctx.deployWatch = watch;
  setInterval(() => watch().catch(() => {}), 10 * 60e3).unref?.();

  let done = false;
  client.on?.(Events.Ready, () => {
    if (done) return;
    done = true;
    setTimeout(() => check().catch((e) => console.warn(`[deploy] ${e.message}`)), 6000).unref?.();
  });
}
