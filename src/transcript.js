// Turns a thread's messages into a plain-text transcript for #modmail.

/** Reads up to `max` messages from a channel, oldest first. */
export async function fetchHistory(channel, max = 1000) {
  const all = [];
  let before;
  while (all.length < max) {
    const page = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    const list = [...(page?.values?.() ?? [])];
    if (!list.length) break;
    all.push(...list);
    before = list.reduce((min, m) => (BigInt(m.id) < BigInt(min) ? m.id : min), list[0].id);
    if (list.length < 100) break;
  }
  return all.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
}

const stamp = (m) => {
  const d = m.createdAt ?? (m.timestamp ? new Date(m.timestamp) : null);
  return d && !isNaN(d) ? d.toISOString().replace('T', ' ').slice(0, 16) : '????-??-?? ??:??';
};

/** One line block per message. Relayed member messages are embeds, so their text comes from the embed. */
export function formatTranscript(messages, { title, opener, closer, reason } = {}) {
  const lines = [
    title ?? 'Transcript',
    opener ? `Opened by: ${opener}` : null,
    closer ? `Closed by: ${closer}${reason ? ` (${reason})` : ''}` : null,
    `Messages: ${messages.length}`,
    '-'.repeat(60),
  ].filter(Boolean);
  for (const m of messages) {
    const who = m.author ? `${m.author.username}${m.author.bot ? ' [bot]' : ''}` : 'unknown';
    const parts = [];
    if (m.content) parts.push(m.content);
    for (const e of m.embeds ?? []) {
      const head = [e.title, e.author?.name].filter(Boolean).join(' · ');
      parts.push(`[embed${head ? `: ${head}` : ''}] ${e.description ?? ''}`.trim());
    }
    for (const a of m.attachments?.values?.() ?? []) parts.push(`[file] ${a.url}`);
    lines.push(`[${stamp(m)}] ${who}: ${parts.join('\n    ') || '(empty)'}`);
  }
  return lines.join('\n');
}
