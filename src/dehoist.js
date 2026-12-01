// Dehoisting: names that start with symbols like "!" jump to the top of the member list. Strip those
// leading symbols; if nothing readable is left, use a plain fallback.

/** The name with leading hoisting characters removed, or null if it doesn't need changing. */
export function dehoistedName(name, chars = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~ ') {
  if (!name) return null;
  let i = 0;
  while (i < name.length && chars.includes(name[i])) i++;
  if (i === 0) return null;
  const rest = name.slice(i).trim();
  return rest.length >= 2 ? rest.slice(0, 32) : 'Moderated name';
}
