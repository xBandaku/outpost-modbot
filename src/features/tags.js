// Tags: saved answers for questions that come up again and again.
//   !tag <name>                  anyone: post it (counts uses)
//   !tags                        anyone: list this server's tags
//   !tag add <name> <text>       staff (Manage messages): create one
//   !tag edit <name> <text>      staff: change it
//   !tag remove <name>           staff: delete it
// Names are short: letters, numbers, - and _. Tags can't ping @everyone/@here or roles.
import { join } from 'node:path';
import { PermissionFlags as P } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';

const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const RESERVED = new Set(['add', 'edit', 'remove', 'delete', 'list', 'info']);
/** Defuses mass and role mentions so a tag can't ping everyone. */
export const defuse = (text) => String(text).replace(/@(everyone|here)/gi, '@​$1').replace(/<@&(\d+)>/g, '<@&​$1>');

export function setupTags(ctx, { now: clock = () => Date.now() } = {}) {
  const { config } = ctx;
  const store = new JsonFile(join(ctx.dataDir, 'tags.json'), { guilds: {} });
  store.data.guilds ??= {};
  const tagsOf = (g) => (store.data.guilds[g] ??= {});
  const isStaff = (member) => ctx.hasPerm(member, P.ManageMessages);

  ctx.command({
    name: 'tag', category: 'General', usage: 'tag <name> | add|edit|remove <name> [text]',
    description: 'post a saved answer (staff: add, edit, remove)',
    run: async ({ message, guild, args, moderator }) => {
      const sub = (args[0] ?? '').toLowerCase();
      const tags = tagsOf(guild.id);
      const has = (n) => Object.hasOwn(tags, n); // not inherited names like __proto__ or constructor
      if (!sub) return message.reply(`Usage: \`${config.prefix}tag <name>\`. \`${config.prefix}tags\` lists them.`);

      if (['add', 'edit', 'remove', 'delete'].includes(sub)) {
        if (!isStaff(moderator)) return message.reply("You don't have permission to change tags (needs Manage messages).");
        const name = (args[1] ?? '').toLowerCase();
        if (!NAME.test(name) || RESERVED.has(name)) return message.reply('Tag names are 1–32 letters, numbers, `-` or `_` (and not add/edit/remove/list).');
        if (sub === 'remove' || sub === 'delete') {
          if (!has(name)) return message.reply(`There's no tag **${name}**.`);
          delete tags[name];
          store.save();
          return message.reply(`🗑️ Removed tag **${name}**.`);
        }
        // Keep line breaks: take the text straight from the message, after the name.
        const raw = message.content ?? '';
        const at = raw.toLowerCase().indexOf(name, raw.toLowerCase().indexOf(sub) + sub.length);
        const text = (at >= 0 ? raw.slice(at + name.length) : args.slice(2).join(' ')).trim().slice(0, 1800);
        if (!text) return message.reply(`Give the tag some text: \`${config.prefix}tag ${sub} ${name} <text>\`.`);
        if (sub === 'add' && has(name)) return message.reply(`**${name}** already exists. Use \`${config.prefix}tag edit ${name} <text>\`.`);
        if (sub === 'edit' && !has(name)) return message.reply(`There's no tag **${name}**. Use \`${config.prefix}tag add\`.`);
        tags[name] = { text, by: message.author.id, at: clock(), uses: (has(name) && tags[name].uses) || 0 };
        store.save();
        return message.reply(`🏷️ ${sub === 'add' ? 'Saved' : 'Updated'} tag **${name}**. Anyone can post it with \`${config.prefix}tag ${name}\`.`);
      }

      const tag = has(sub) ? tags[sub] : null;
      if (!tag) {
        const close = Object.keys(tags).filter((n) => n.includes(sub) || sub.includes(n)).slice(0, 5);
        return message.reply(`There's no tag **${sub}**.${close.length ? ` Did you mean ${close.map((n) => `\`${n}\``).join(', ')}?` : ` \`${config.prefix}tags\` lists them.`}`);
      }
      tag.uses = (tag.uses ?? 0) + 1;
      store.save();
      await message.reply(defuse(tag.text));
    },
  });

  ctx.command({
    name: 'tags', category: 'General', usage: 'tags', description: 'list this server\'s saved answers',
    run: async ({ message, guild }) => {
      const list = Object.entries(tagsOf(guild.id)).sort(([a], [b]) => a.localeCompare(b));
      if (!list.length) return message.reply(`No tags yet. Staff can add one with \`${config.prefix}tag add <name> <text>\`.`);
      await message.reply({ embeds: [ctx.card({
        kind: 'info', title: `🏷️ Tags (${list.length})`,
        summary: list.map(([n, t]) => `\`${n}\` · ${t.uses ?? 0} use${t.uses === 1 ? '' : 's'}`).join('\n').slice(0, 3800),
        footer: `${config.prefix}tag <name> posts one`,
      })] });
    },
  });
}
