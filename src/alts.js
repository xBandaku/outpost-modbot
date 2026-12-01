// Ban-evasion alt detection: does a new member's name look like someone who was recently banned?
import { foldText } from './automod.js';
import { editDistance } from './links.js';

/** "xX_Sp4mmer99_Xx" → "spammer": folds look-alike letters (4→a), drops digits, symbols and xX padding. */
export function nameKey(name) {
  return foldText(name ?? '')
    .replace(/[^a-z]/g, '')
    .replace(/^x+([a-z]{3,}?)x+$/, '$1'); // xXnameXx padding, only when it wraps both ends
}

/**
 * Finds the banned entry a new member's names (username, display name) most look like.
 * banned: [{ userId, names: [..], at }]. Returns { entry, name, why } or null.
 * Short names (under 4 letters) are skipped: too many innocent matches.
 */
export function findAlt(names, banned) {
  const keys = [...new Set(names.filter(Boolean).map(nameKey))].filter((k) => k.length >= 4);
  let best = null;
  for (const entry of banned) {
    for (const bannedName of entry.names) {
      const b = nameKey(bannedName);
      if (b.length < 4) continue;
      for (const k of keys) {
        const d = k === b ? 0 : editDistance(k, b);
        const limit = b.length >= 8 ? 2 : 1;
        if (d <= limit && (!best || d < best.d)) {
          best = { entry, name: bannedName, d, why: d === 0 ? 'same name (ignoring numbers and symbols)' : `${d} letter${d > 1 ? 's' : ''} different` };
        }
      }
    }
  }
  return best && { entry: best.entry, name: best.name, why: best.why };
}
