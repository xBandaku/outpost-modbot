// Self-assign roles: react on the role menu to get a role, remove the reaction to drop it.
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';

export function setupReactionRoles(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const menu = config.reactionRoles;
  if (!menu?.roles?.length) return;
  const store = new JsonFile(join(ctx.dataDir, 'rolemenu.json'), { messageIds: [] });

  const entryFor = (emoji) => menu.roles.find((r) => r.emoji === emoji.name || (emoji.id && r.emoji.includes(emoji.id)));

  ctx.command({
    name: 'rolemenu', category: 'Setup', perm: P.ManageRoles, usage: 'rolemenu', description: 'post the self-assign role menu here',
    run: async ({ message, guild }) => {
      // Create any ping roles that don't exist yet. New roles land just above @everyone, below the bot.
      const created = [];
      for (const r of menu.roles) {
        if (ctx.findRole(guild, r.role)) continue;
        const role = await guild.createRole({ name: r.role, color: r.color ?? 0, reason: 'Self-assign role menu' });
        await role.edit({ mentionable: true }).catch(() => {});
        created.push(r.role);
      }
      const lines = menu.roles.map((r) => `${r.emoji}  **${r.role}**: ${r.label}`);
      const posted = await client.channels.send(message.channelId, {
        embeds: [ctx.embed('fun', menu.title ?? '🎭 Pick your roles', [])
          .setDescription(`${menu.intro ?? 'React to get a role. Remove your reaction to drop it.'}\n\n${lines.join('\n')}`)],
      });
      for (const r of menu.roles) await posted.react(r.emoji).catch((e) => console.warn(`[rolemenu] react ${r.emoji}: ${e.message}`));
      store.data.messageIds.push(posted.id);
      store.save();
      ctx.markBotDeleted(message.id);
      await message.delete().catch(() => {});
      if (created.length) {
        await ctx.log(guild, config.channels.modLog, ctx.card({
          kind: 'create', title: '🎭 Role menu posted', author: message.author,
          summary: `<@${message.author.id}> posted the role menu in <#${message.channelId}>.`,
          details: [`➕ **Roles created:** ${created.join(', ')}`],
        }));
      }
    },
  });

  async function toggle(payload, add) {
    if (!store.data.messageIds.includes(payload.messageId) || payload.userId === client.user.id) return;
    const entry = entryFor(payload.emoji);
    if (!entry) return;
    const guild = payload.reaction?.guild ?? client.guilds.get(payload.reaction?.guildId);
    if (!guild) return;
    const role = ctx.findRole(guild, entry.role);
    const member = payload.member ?? (await guild.members.resolve(payload.userId).catch(() => null));
    if (!role || !member || member.user.bot) return;
    try {
      if (add && !member.roles.has(role.id)) await member.roles.add(role.id);
      if (!add && member.roles.has(role.id)) await member.roles.remove(role.id);
    } catch (err) {
      console.warn(`[rolemenu] ${add ? 'add' : 'remove'} ${role.name} for ${member.user.username}: ${err.message}`);
    }
  }

  client.on(Events.MessageReactionAdd, (p) => toggle(p, true));
  client.on(Events.MessageReactionRemove, (p) => toggle(p, false));
}
