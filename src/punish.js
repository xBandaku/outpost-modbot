// The punishment ladder: what happens automatically when someone reaches N active warnings.
// Each server sets its own with !punishment (stored as warnings.punishments); without one, the old
// timeoutAt / kickAt settings are used, so existing setups behave exactly as before.
import { parseDuration, formatDuration } from './automod.js';

export const ACTIONS = ['none', 'timeout', 'mute', 'kick', 'ban'];
const MAX_TIMEOUT_MS = 28 * 864e5;

/** { "3": { action: 'timeout', ms }, "5": { action: 'kick' } } from settings. */
export function ladderFrom(warnings = {}) {
  if (warnings.punishments && typeof warnings.punishments === 'object') return warnings.punishments;
  const ladder = {};
  if (warnings.timeoutAt) ladder[warnings.timeoutAt] = { action: 'timeout', ms: (warnings.timeoutMinutes ?? 60) * 60e3 };
  if (warnings.kickAt) ladder[warnings.kickAt] = { action: 'kick' };
  return ladder;
}

/**
 * What to do at `count` warnings: the step for exactly that count. Past the top of the ladder, the
 * top step repeats when it removes them (kick/ban), so they can't rack up warnings for free.
 */
export function stepFor(ladder, count) {
  const exact = ladder[count];
  if (exact && exact.action !== 'none') return exact;
  const counts = Object.keys(ladder).map(Number).filter((n) => ladder[n].action !== 'none').sort((a, b) => a - b);
  const top = counts.at(-1);
  if (top && count > top && ['kick', 'ban'].includes(ladder[top].action)) return ladder[top];
  return null;
}

/** "!punishment 3 mute 2h" args → { count, step } or { error }. */
export function parsePunishment(args) {
  const count = Number.parseInt(args[0], 10);
  if (!Number.isInteger(count) || count < 1 || count > 50) return { error: 'Give a warning count from 1 to 50.' };
  const action = (args[1] ?? '').toLowerCase();
  if (!ACTIONS.includes(action)) return { error: `Action must be one of: ${ACTIONS.join(', ')}.` };
  const ms = args[2] ? parseDuration(args[2]) : null;
  if (args[2] && !ms) return { error: 'Durations look like 30m, 12h or 7d.' };
  if (action === 'timeout' && !ms) return { error: 'A timeout needs a duration, e.g. `timeout 1h`.' };
  if (action === 'timeout' && ms > MAX_TIMEOUT_MS) return { error: 'Timeouts can be at most 28 days.' };
  if (ms && !['timeout', 'mute', 'ban'].includes(action)) return { error: `\`${action}\` doesn't take a duration.` };
  return { count, step: action === 'none' ? { action } : { action, ...(ms ? { ms } : {}) } };
}

export function describeStep(step) {
  if (!step || step.action === 'none') return 'nothing';
  const len = step.ms ? ` for ${formatDuration(step.ms)}` : step.action === 'ban' || step.action === 'mute' ? ' (permanent)' : '';
  return `${step.action}${len}`;
}

export function describeLadder(ladder) {
  const rows = Object.keys(ladder).map(Number).sort((a, b) => a - b).filter((n) => ladder[n].action !== 'none');
  return rows.length ? rows.map((n) => `**${n}** warning${n === 1 ? '' : 's'} → ${describeStep(ladder[n])}`) : ['No automatic punishments.'];
}
