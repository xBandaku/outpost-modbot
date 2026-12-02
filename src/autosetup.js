// !autosetup's brain: looks at a server's channels, roles and size and suggests settings.
// Pure function (no API calls) so it's easy to test; the command shows the plan and only applies it
// after the admin confirms with a reaction.
import { foldText } from './automod.js';

const TEXT = new Set([0, 5]); // text and announcement channels

// [setting, patterns best-first, why]
const CHANNEL_RULES = [
  ['modlog', [/^mod-?logs?$/, /^(staff|audit|server)-?logs?$/, /^logs?$/, /mod-?log/], 'cases, joins/leaves and server changes go here'],
  ['automodlog', [/^automod(-?logs?)?$/, /automod/], 'automod hits, reports and alerts go here'],
  ['messagelog', [/^message-?logs?$/, /^msg-?logs?$/, /message-?log/], 'edited and deleted messages go here'],
  ['welcome', [/^welcome$/, /^welcome/, /arrivals|joins|lobby/], 'welcome messages'],
  ['goodbye', [/^goodbyes?$/, /goodbye|farewell|leaves/], 'goodbye messages'],
  ['rules', [/^rules$/, /^(server-?)?rules/, /rules/], 'the channel {rules} links to'],
  ['starboard', [/^starboard$/, /starboard|hall-?of-?fame|best-?of|highlights/], 'starboard'],
  ['polls', [/^polls?$/, /polls?|votes?/], 'where !poll posts'],
  ['freegames', [/^free-?games$/, /free-?games|freebies|game-?deals/], 'free game alerts'],
  ['verifychannel', [/^verify$/, /verif|accept-?the-?rules|get-?verified/], 'the react-to-verify panel'],
  ['honeypotchannel', [/^honeypot$/, /honeypot|do-?not-?post|bot-?trap/], 'spam-bot trap'],
];

const STAFF_PERMS = ['Administrator', 'ManageGuild', 'BanMembers', 'KickMembers', 'ModerateMembers', 'ManageMessages'];
const MOD_PERMS = ['BanMembers', 'KickMembers', 'ModerateMembers'];

/** Channel/role name made comparable: lookalike letters folded, emoji and decorations dropped. */
export const plainName = (name) => foldText(name ?? '').replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');

function pickChannel(channels, patterns, taken) {
  for (const re of patterns) {
    const hit = channels.find((c) => !taken.has(c.id) && re.test(plainName(c.name)));
    if (hit) return hit;
  }
  return null;
}

/**
 * snapshot: { memberCount, channels: [{ id, name, type }], roles: [{ id, name, position, managed, perms: Set<string> }], botRoleIds }
 * current: the server's current settings, read with get(settingName).
 * Returns { changes: [{ setting, value, display, why }], notes: [string], stats }.
 */
export function planAutoSetup(snapshot, get) {
  const changes = [];
  const notes = [];
  const n = Number(snapshot.memberCount ?? 0);
  const textChannels = (snapshot.channels ?? []).filter((c) => TEXT.has(c.type));
  const taken = new Set();
  const found = {};
  const propose = (setting, value, display, why) => {
    const now = get(setting);
    // A channel setting may still hold the channel's name from before IDs were stored: same channel, nothing to change.
    const sameChannel = typeof now === 'string' && textChannels.some((c) => c.id === value && (c.id === now || c.name === now));
    const same = sameChannel || (Array.isArray(value) ? JSON.stringify([...(now ?? [])].sort()) === JSON.stringify([...value].sort()) : now === value);
    if (!same) changes.push({ setting, value, display, why });
  };

  for (const [setting, patterns, why] of CHANNEL_RULES) {
    const ch = pickChannel(textChannels, patterns, taken);
    if (!ch) continue;
    taken.add(ch.id);
    found[setting] = ch;
    const action = { ban: 'banned', kick: 'kicked', timeout: 'timed out' }[get('honeypotaction') ?? 'ban'] ?? 'banned';
    propose(setting, ch.id, `#${ch.name}`, setting === 'honeypotchannel' ? `${why}: ⚠️ anyone who posts there gets ${action}` : why);
  }
  if (!found.goodbye && found.welcome) propose('goodbye', found.welcome.id, `#${found.welcome.name}`, 'goodbyes in the welcome channel (no goodbye channel found)');
  for (const [setting, label] of [['modlog', 'mod log'], ['automodlog', 'automod log'], ['messagelog', 'message log']]) {
    if (!found[setting] && !textChannels.some((c) => c.id === get(setting) || c.name === get(setting))) notes.push(`No ${label} channel yet: \`!setup\` can create a private channel for staff.`);
  }

  const roles = (snapshot.roles ?? []).filter((r) => !r.managed && !snapshot.botRoleIds?.includes(r.id) && r.name !== '@everyone');
  const staff = roles.filter((r) => STAFF_PERMS.some((p) => r.perms.has(p))).sort((a, b) => b.position - a.position);
  if (staff.length) propose('staffroles', staff.map((r) => r.name), staff.map((r) => `@${r.name}`).join(', '), 'roles with moderation permissions');
  const mods = staff.filter((r) => MOD_PERMS.some((p) => r.perms.has(p)) || r.perms.has('ManageMessages'));
  const pingRole = mods.at(-1) ?? staff.at(-1);
  if (pingRole) propose('modrole', pingRole.name, `@${pingRole.name}`, 'pinged for modmail and tickets (the most junior staff role)');
  const memberRole = roles.find((r) => /^(members?|verified|citizens?)$/.test(plainName(r.name)));
  if (memberRole) propose('memberrole', memberRole.name, `@${memberRole.name}`, 'given on join / after verifying');
  const muted = roles.find((r) => /^muted?$/.test(plainName(r.name)));
  if (muted) propose('mutedrole', muted.name, `@${muted.name}`, 'used by !mute');
  else notes.push('No Muted role yet: `!setup` creates one that can\'t talk anywhere.');

  propose('automod', true, 'on', 'spam, invites, mass mentions');
  propose('linkscan', true, 'on', 'blocks known scam/phishing links');
  propose('antieveryone', true, 'on', 'stops @everyone/@here from members');
  propose('antinuke', true, 'on', 'stops mass channel/role deletes and bans');
  propose('raid', n >= 50, n >= 50 ? 'on' : 'off', n >= 50 ? `${n} members: worth watching for join floods` : `only ${n} members: raid alerts would mostly be noise`);
  propose('newaccountdays', n >= 200 ? 7 : 3, n >= 200 ? '7' : '3', 'flag brand-new accounts that join');
  propose('leveling', n >= 10, n >= 10 ? 'on' : 'off', n >= 10 ? 'XP and levels keep chat going' : 'too few members for levels yet');
  if (found.welcome) propose('welcomeon', true, 'on', `#${found.welcome.name} exists`);
  if (found.starboard) propose('starboardon', true, 'on', `#${found.starboard.name} exists`);
  if (found.freegames) propose('freegameson', true, 'on', `#${found.freegames.name} exists`);
  if (found.verifychannel && memberRole) propose('verification', true, 'on', `#${found.verifychannel.name} and @${memberRole.name} exist`);
  else if (found.verifychannel) notes.push(`#${found.verifychannel.name} looks like a verify channel, but there's no Member/Verified role, so verification stays as it is.`);
  if (found.honeypotchannel) {
    propose('honeypot', true, 'on', 'spam-bot trap channel found');
    if (plainName(found.honeypotchannel.name) !== (found.honeypotchannel.name ?? '').toLowerCase()) notes.push(`#${found.honeypotchannel.name} uses look-alike letters; it's matched anyway.`);
  }

  return { changes, notes, stats: { members: n, channels: textChannels.length, roles: roles.length, staffRoles: staff.length } };
}
