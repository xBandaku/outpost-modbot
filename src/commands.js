// Reading a command out of a message. Fluxer has no bot slash commands (no application commands or
// interactions in its API), so the closest thing is accepting "/name args" as plain text: the Outpost
// client sends any "/word" it doesn't know itself as a normal message, which the bot then reads.
// The client handles these itself and never sends them, so they can't be bot commands:
export const CLIENT_SLASH = new Set(['nick', 'kick', 'ban', 'msg', 'me', 'spoiler', 'tts', 'shrug', 'tableflip', 'unflip', 'saved', 'sticker', 'gif']);

/**
 * Works out whether `content` is a bot command.
 * Returns { name, args, prefix, via: 'prefix'|'slash' } or null. Slash form only matches real bot
 * commands (so "/shrug" or a file path like "/home/x" is left alone).
 */
export function parseInvocation(content, { prefix = '!', slash = true, has = () => false } = {}) {
  const text = content ?? '';
  for (const [p, via] of [[prefix, 'prefix'], slash && prefix !== '/' ? ['/', 'slash'] : null].filter(Boolean)) {
    if (!p || !text.startsWith(p)) continue;
    const [raw, ...args] = text.slice(p.length).trim().split(/\s+/);
    const name = (raw ?? '').toLowerCase();
    if (via === 'slash' && (!has(name) || CLIENT_SLASH.has(name))) return null;
    return { name, args: args.filter((a) => a !== ''), prefix: p, via };
  }
  return null;
}

/** Edit distance where swapping two neighbouring letters ("wanr" -> "warn") counts as one typo. */
export function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** "Did you mean" for a mistyped command: closest names, prefix matches first. */
export function suggest(name, names, max = 3) {
  if (!name) return [];
  const scored = names.map((n) => ({ n, d: n.startsWith(name) ? 0 : distance(name, n) }))
    .filter(({ n, d }) => d <= Math.max(1, Math.floor(Math.min(name.length, n.length) / 3)))
    .sort((a, b) => a.d - b.d || a.n.localeCompare(b.n));
  return scored.slice(0, max).map((s) => s.n);
}
