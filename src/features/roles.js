// Self-assign roles: react on a role menu to get a role, remove the reaction to drop it.
//
// `!rolemenu` posts the menu from config.json (reactionRoles), as before. Custom menus are built in chat:
//   !rolemenu new <title>                  post an empty menu here (gets a number, e.g. #2)
//   !rolemenu add <n> <emoji> <role>       add a role (custom emoji work too)
//   !rolemenu remove <n> <emoji>           take one out
//   !rolemenu unique <n> on|off            "pick one": choosing a role drops the others (colour roles)
//   !rolemenu list                         this server's menus
//   !rolemenu delete <n>                   delete a menu and its message
// Roles with admin or moderation powers can't be put on a menu.
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';

const strip = (s) => String(s ?? '').replace(/️/g, '');
/** "<:pog:123>" / "<a:pog:123>" -> { id, name }; "🎮" -> { name }; anything else -> null. */
export function parseEmoji(text) {
  const t = String(text ?? '').trim();
  const custom = /^<a?:(\w+):(\d+)>$/.exec(t);
  if (custom) return { id: custom[2], name: custom[1], display: t };
  // A single emoji (possibly with skin tone / joiners), no letters or digits.
  if (t && t.length <= 16 && !/[\w\s<>#@]/.test(t)) return { name: t, display: t };
  return null;
}
/** Does a reaction's emoji match a stored menu emoji? */
export const sameEmoji = (stored, reacted) => (stored.id ? stored.id === reacted?.id : strip(stored.emoji ?? stored.name) === strip(reacted?.name));

export function setupReactionRoles(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const legacy = new JsonFile(join(ctx.dataDir, 'rolemenu.json'), { messageIds: [] });
  const store = new JsonFile(join(ctx.dataDir, 'rolemenus.json'), { next: {}, menus: {} });
  store.data.next ??= {};
  store.data.menus ??= {};
  // Powers that must never be self-assignable.
  const DANGEROUS = ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'BanMembers', 'KickMembers', 'ModerateMembers', 'ManageMessages', 'MentionEveryone', 'ManageWebhooks']
    .map((n) => P[n]).filter((b) => typeof b === 'bigint').reduce((a, b) => a | b, 0n);
  const menuKey = (guildId, n) => `${guildId}:${n}`;
  const menusOf = (guildId) => Object.values(store.data.menus).filter((m) => m.guildId === guildId).sort((a, b) => a.number - b.number);
  const byMessage = (messageId) => Object.values(store.data.menus).find((m) => m.messageId === messageId);

  const menuEmbed = (m, guild) => ctx.embed('fun', m.title, []).setDescription([
    m.unique ? 'React to pick **one** role. Picking another swaps it.' : 'React to get a role. Remove your reaction to drop it.',
    '',
    ...(m.roles.length ? m.roles.map((r) => `${r.display}  <@&${r.roleId}>${guild?.roles?.get?.(r.roleId) ? '' : ' *(role deleted)*'}`) : ['*No roles yet. Staff: `' + `${config.prefix}rolemenu add ${m.number} <emoji> <role>` + '`*']),
  ].join('\n')).setFooter({ text: `Role menu #${m.number}` });
  ctx.roleMenus = () => store.data.menus;

  async function refresh(m, guild) {
    const msg = await client.channels.fetchMessage(m.channelId, m.messageId).catch(() => null);
    if (msg && !m.linked) await msg.edit({ embeds: [menuEmbed(m, guild)] }).catch(() => {});
    return msg;
  }

  /** Why this role can't go on a menu, or null if it's fine. */
  async function roleProblem(guild, role, moderator) {
    if (!role) return "I can't find that role.";
    if (role.id === guild.id || role.managed) return "That role can't be given out.";
    if ((BigInt(role.permissions?.bitfield ?? role.permissions ?? 0) & DANGEROUS) !== 0n) return `**${role.name}** has moderation or admin powers, so it can't be self-assignable.`;
    const me = guild.members.me ?? (await guild.members.fetchMe?.().catch(() => null));
    if (me && (role.position ?? 0) >= ctx.highestPosition(me)) return `**${role.name}** is at or above my highest role. Move the bot's role higher first.`;
    const privileged = moderator?.id === guild.ownerId || ctx.isBotOwner(moderator);
    if (!privileged && (role.position ?? 0) >= ctx.highestPosition(moderator)) return `**${role.name}** is at or above your highest role.`;
    return null;
  }
  const roleFrom = (guild, text) => {
    const t = String(text ?? '').trim();
    const id = /^<@&(\d+)>$/.exec(t)?.[1] ?? (/^\d{15,}$/.test(t) ? t : null);
    return id ? guild.roles.get(id) : ctx.findRole(guild, t.replace(/^@/, ''));
  };

  const attaching = new Set();
  ctx.publishRoleMenu = async ({ guild, moderator, channelId, messageId, title, unique, pairs }) => {
    if (!pairs.length || pairs.length > 20) throw new Error('Choose between 1 and 20 emoji and role pairs.');
    const bot = guild.members.me ?? await guild.members.fetchMe();
    if (!bot?.permissions?.has?.(P.ManageRoles)) throw new Error('The bot needs Manage Roles to publish a role menu.');
    const roles = [];
    for (const pair of pairs) {
      const emoji = parseEmoji(pair.emoji);
      if (!emoji || roles.some((entry) => sameEmoji(entry, emoji))) throw new Error('Each role needs a different valid emoji.');
      const role = guild.roles.get(pair.roleId);
      const problem = await roleProblem(guild, role, moderator);
      if (problem) throw new Error(problem);
      if (roles.some((entry) => entry.roleId === role.id)) throw new Error('Each role can appear only once in a menu.');
      roles.push({ emoji: emoji.name, id: emoji.id ?? null, display: emoji.display, roleId: role.id });
    }
    if (messageId && (byMessage(messageId) || legacy.data.messageIds.includes(messageId) || attaching.has(messageId))) {
      throw new Error('That message already has a role menu or is being configured.');
    }
    if (messageId) attaching.add(messageId);
    let posted;
    try {
      const menu = { guildId: guild.id, channelId, title, roles, unique, linked: Boolean(messageId) };
      posted = messageId ? await client.channels.fetchMessage(channelId, messageId)
        : await client.channels.send(channelId, { embeds: [menuEmbed({ ...menu, number: 'new' }, guild)], allowedMentions: { parse: [] } });
      if (!posted) throw new Error('Could not find or post the role menu message.');
      if (messageId && ![moderator.id, client.user?.id].includes(posted.author?.id)) {
        throw new Error('Choose a message posted by you or Outpost Head Bot.');
      }
      for (const role of roles) await posted.react(role.id ? `${role.emoji}:${role.id}` : role.emoji);
      const number = (store.data.next[guild.id] ?? 0) + 1;
      Object.assign(menu, { number, messageId: posted.id });
      store.data.next[guild.id] = number;
      store.data.menus[menuKey(guild.id, number)] = menu;
      try { store.save(); }
      catch (error) { delete store.data.menus[menuKey(guild.id, number)]; throw error; }
      if (!messageId) await posted.edit({ embeds: [menuEmbed(menu, guild)], allowedMentions: { parse: [] } }).catch(() => {});
      return menu;
    } catch (error) {
      if (!messageId) await posted?.delete?.().catch(() => {});
      throw error;
    } finally {
      if (messageId) attaching.delete(messageId);
    }
  };

  async function postLegacy(message, guild) {
    const menu = config.reactionRoles;
    if (!menu?.roles?.length) return message.reply(`No default menu is configured. Build one: \`${config.prefix}rolemenu new Pick your roles\`.`);
    const created = [];
    for (const r of menu.roles) {
      if (ctx.findRole(guild, r.role)) continue;
      const role = await guild.createRole({ name: r.role, color: r.color ?? 0, reason: 'Self-assign role menu' });
      await role.edit({ mentionable: true }).catch(() => {});
      created.push(r.role);
    }
    const lines = menu.roles.map((r) => `${r.emoji}  **${r.role}**: ${r.label}`);
    const posted = await client.channels.send(message.channelId, {
      embeds: [ctx.embed('fun', menu.title ?? '🎭 Pick your roles', []).setDescription(`${menu.intro ?? 'React to get a role. Remove your reaction to drop it.'}\n\n${lines.join('\n')}`)],
    });
    for (const r of menu.roles) await posted.react(r.emoji).catch((e) => console.warn(`[rolemenu] react ${r.emoji}: ${e.message}`));
    legacy.data.messageIds.push(posted.id);
    legacy.save();
    ctx.markBotDeleted(message.id);
    await message.delete().catch(() => {});
    if (created.length) {
      await ctx.log(guild, config.channels.modLog, ctx.card({
        kind: 'create', title: '🎭 Role menu posted', author: message.author,
        summary: `<@${message.author.id}> posted the role menu in <#${message.channelId}>.`, details: [`➕ **Roles created:** ${created.join(', ')}`],
      }));
    }
  }

  ctx.command({
    name: 'rolemenu', category: 'Setup', perm: P.ManageRoles, usage: 'rolemenu [new <title> | add <n> <emoji> <role> | remove <n> <emoji> | unique <n> on|off | list | delete <n>]',
    description: 'self-assign role menus: the default one, or build your own',
    run: async ({ message, guild, args, moderator }) => {
      const sub = (args[0] ?? '').toLowerCase();
      if (!sub) return postLegacy(message, guild);
      const n = Number.parseInt(args[1], 10);
      const m = Number.isInteger(n) ? store.data.menus[menuKey(guild.id, n)] : null;
      const need = () => message.reply(`There's no role menu #${args[1] ?? '?'} here. \`${config.prefix}rolemenu list\` shows them.`);

      if (sub === 'new') {
        const title = args.slice(1).join(' ').trim().slice(0, 100) || '🎭 Pick your roles';
        const number = (store.data.next[guild.id] ?? 0) + 1;
        const menu = { guildId: guild.id, number, title, channelId: message.channelId, messageId: null, roles: [], unique: false };
        const posted = await client.channels.send(message.channelId, { embeds: [menuEmbed(menu, guild)] }).catch(() => null);
        if (!posted) return message.reply("I couldn't post here. The Bot role needs Send messages and Embed links.");
        menu.messageId = posted.id;
        store.data.next[guild.id] = number;
        store.data.menus[menuKey(guild.id, number)] = menu;
        store.save();
        return message.reply(`🎭 Role menu **#${number}** posted. Add roles: \`${config.prefix}rolemenu add ${number} 🎮 Gamer\`.`);
      }
      if (sub === 'list') {
        const list = menusOf(guild.id);
        return message.reply(list.length ? list.map((x) => `**#${x.number}** ${x.title} · <#${x.channelId}> · ${x.roles.length} role${x.roles.length === 1 ? '' : 's'}${x.unique ? ' · pick one' : ''}`).join('\n') : `No custom menus yet: \`${config.prefix}rolemenu new <title>\`.`);
      }
      if (!m) return need();

      if (sub === 'add') {
        const emoji = parseEmoji(args[2]);
        if (!emoji) return message.reply(`Usage: \`${config.prefix}rolemenu add ${m.number} <emoji> <role>\`, e.g. \`🎮 Gamer\`.`);
        const role = roleFrom(guild, args.slice(3).join(' '));
        const problem = await roleProblem(guild, role, moderator);
        if (problem) return message.reply(problem);
        if (m.roles.some((r) => sameEmoji(r, emoji))) return message.reply(`${emoji.display} is already used on this menu.`);
        if (m.roles.length >= 20) return message.reply('A menu can hold 20 roles. Make another one.');
        m.roles.push({ emoji: emoji.name, id: emoji.id ?? null, display: emoji.display, roleId: role.id });
        store.save();
        const msg = await refresh(m, guild);
        await msg?.react?.(emoji.id ? `${emoji.name}:${emoji.id}` : emoji.name).catch(() => {});
        return message.reply(`✅ ${emoji.display} now gives <@&${role.id}> on menu #${m.number}.`);
      }
      if (sub === 'remove') {
        const emoji = parseEmoji(args[2]);
        const before = m.roles.length;
        m.roles = m.roles.filter((r) => !(emoji && sameEmoji(r, emoji)));
        if (m.roles.length === before) return message.reply(`That emoji isn't on menu #${m.number}.`);
        store.save();
        await refresh(m, guild);
        return message.reply(`🗑️ Removed ${emoji.display} from menu #${m.number}. People keep the role until they remove it themselves.`);
      }
      if (sub === 'unique') {
        m.unique = /^(on|yes|true)$/i.test(args[2] ?? '');
        store.save();
        await refresh(m, guild);
        return message.reply(m.unique ? `🎯 Menu #${m.number} is now **pick one**: choosing a role drops the others from this menu.` : `Menu #${m.number} lets people pick any number of roles again.`);
      }
      if (sub === 'delete') {
        const msg = m.linked ? null : await client.channels.fetchMessage(m.channelId, m.messageId).catch(() => null);
        await msg?.delete?.().catch(() => {});
        delete store.data.menus[menuKey(guild.id, m.number)];
        store.save();
        return message.reply(`🗑️ Deleted role menu #${m.number}.`);
      }
      return message.reply(`Usage: \`${config.prefix}rolemenu new|add|remove|unique|list|delete\`. \`${config.prefix}help rolemenu\` explains each.`);
    },
  });

  // ---------- reactions ----------
  const legacyEntry = (emoji) => config.reactionRoles?.roles?.find((r) => r.emoji === emoji.name || (emoji.id && r.emoji.includes(emoji.id)));

  async function toggle(payload, add) {
    if (payload.userId === client.user.id) return;
    const custom = byMessage(payload.messageId);
    const isLegacy = !custom && legacy.data.messageIds.includes(payload.messageId);
    if (!custom && !isLegacy) return;
    const guild = payload.reaction?.guild ?? client.guilds.get(payload.reaction?.guildId ?? payload.guildId);
    if (!guild || (custom && custom.guildId !== guild.id)) return;
    const member = payload.member ?? (await guild.members.resolve(payload.userId).catch(() => null));
    if (!member || member.user?.bot) return;

    let role;
    let entry;
    if (custom) {
      entry = custom.roles.find((r) => sameEmoji(r, payload.emoji));
      role = entry && guild.roles.get(entry.roleId);
    } else {
      const l = legacyEntry(payload.emoji);
      role = l && ctx.findRole(guild, l.role);
    }
    if (!role) return;
    if (add && custom && ((BigInt(role.permissions?.bitfield ?? role.permissions ?? 0) & DANGEROUS) !== 0n || role.managed)) return;
    try {
      if (add && !member.roles.has(role.id)) await member.roles.add(role.id);
      if (!add && member.roles.has(role.id)) await member.roles.remove(role.id);
      // "Pick one" menus: drop the menu's other roles and their reactions.
      if (add && custom?.unique) {
        const msg = await client.channels.fetchMessage(custom.channelId, custom.messageId).catch(() => null);
        for (const other of custom.roles) {
          if (other === entry) continue;
          if (member.roles.has(other.roleId)) await member.roles.remove(other.roleId).catch(() => {});
          await msg?.removeReaction?.(other.id ? `${other.emoji}:${other.id}` : other.emoji, member.id).catch(() => {});
        }
      }
    } catch (err) {
      console.warn(`[rolemenu] ${add ? 'add' : 'remove'} ${role.name} for ${member.user?.username}: ${err.message}`);
    }
  }
  ctx.roleMenuToggle = toggle;

  client.on(Events.MessageReactionAdd, (p) => { toggle(p, true).catch(() => {}); });
  client.on(Events.MessageReactionRemove, (p) => { toggle(p, false).catch(() => {}); });
}
