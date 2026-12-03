// Poll helpers: reading "!poll 1h Question? | A | B" and turning vote counts into a results card.
import { parseDuration } from './automod.js';

export const NUMBERS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
export const YES_NO = ['👍', '👎'];
export const MAX_POLL_MS = 30 * 864e5;

/**
 * "[duration] Question | option | option ..." → { question, options: [{emoji, label}], ms } or { error }.
 * With no "|", it's a yes/no poll.
 */
export function parsePoll(args) {
  const words = [...args];
  const ms = parseDuration(words[0]);
  if (ms) words.shift();
  if (ms && ms > MAX_POLL_MS) return { error: 'Polls can run for at most 30 days.' };
  const parts = words.join(' ').split('|').map((s) => s.trim());
  const question = parts.shift();
  if (!question) return { error: 'Give a question.' };
  const labels = parts.filter(Boolean);
  if (parts.length && labels.length < 2) return { error: 'Give at least 2 options, separated by `|`.' };
  return pollFromFields(question, labels, ms);
}

export function pollFromFields(question, labels, ms) {
  question = question.trim();
  if (!question) return { error: 'Give a question.' };
  if (ms > MAX_POLL_MS) return { error: 'Polls can run for at most 30 days.' };
  if (labels.length === 1) return { error: 'Give at least two options or leave them blank for Yes and No.' };
  if (labels.length > NUMBERS.length) return { error: `At most ${NUMBERS.length} options.` };
  const options = labels.length
    ? labels.map((label, i) => ({ emoji: NUMBERS[i], label: label.slice(0, 100) }))
    : [{ emoji: YES_NO[0], label: 'Yes' }, { emoji: YES_NO[1], label: 'No' }];
  return { question: question.slice(0, 250), options, ms: ms ?? null };
}

/** counts: number per option, same order. Returns result lines with bars, winners marked. */
export function formatResults(options, counts) {
  const total = counts.reduce((a, b) => a + b, 0);
  const top = Math.max(0, ...counts);
  const lines = options.map((o, i) => {
    const n = counts[i] ?? 0;
    const pct = total ? Math.round((n / total) * 100) : 0;
    const bar = '█'.repeat(Math.round(pct / 10)) + '░'.repeat(10 - Math.round(pct / 10));
    const win = total && n === top ? ' 🏆' : '';
    return `${o.emoji} **${o.label}**${win}\n\`${bar}\` ${pct}% (${n} vote${n === 1 ? '' : 's'})`;
  });
  return { lines, total };
}
