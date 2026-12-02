// Suggestions: `!suggest <idea>` posts a numbered card in #suggestions with 👍 / 👎 for voting.
// Staff answer with `!suggestion approve|deny|consider|done <number> [note]`: the card changes colour and
// status, shows the vote count at that moment and the note, and the author gets a DM.
import { join } from 'node:path';
import { PermissionFlags as P } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';

export const SUGGESTION_DEFAULTS = { enabled: true, channel: 'suggestions', cooldownSeconds: 60 };
export const STATUSES = {
  open: { label: 'Open for votes', icon: '💡', kind: 'info' },
  consider: { label: 'Under consideration', icon: '🤔', kind: 'update' },
  approve: { label: 'Approved', icon: '✅', kind: 'create' },
  deny: { label: 'Denied', icon: '❌', kind: 'delete' },
  done: { label: 'Done', icon: '🎉', kind: 'create' },
};
const UP = '👍';
const DOWN = '👎';

/** 👍 and 👎 counts from a fetched message (the bot's own reaction isn't a vote). */
export function voteCounts(msg) {
  const out = { up: 0, down: 0 };
  for (const r of msg?.reactions?.cache?.values?.() ?? msg?.reactions ?? []) {
    const name = String(r.emoji?.name ?? '').replace(/️/g, '');
    const n = Math.max(0, (Number(r.count) || 0) - (r.me ? 1 : 0));
    if (name === UP) out.up = n;
    if (name === DOWN) out.down = n;
  }
  return out;
}

export function setupSuggestions(ctx, { now: clock = () => Date.now() } = {}) {
  const { client, config } = ctx;
  const opts = () => ({ ...SUGGESTION_DEFAULTS, ...(config.suggestions ?? {}) });
  const store = new JsonFile(join(ctx.dataDir, 'suggestions.json'), { next: {}, items: {} });
  store.data.next ??= {};
  store.data.items ??= {};
  const last = new Map(); // guild:user -> time of their last suggestion

  const card = (s, votes = null) => {
    const st = STATUSES[s.status] ?? STATUSES.open;
    return ctx.card({
      kind: st.kind, title: `${st.icon} Suggestion #${s.number}`,
      summary: s.text,
      details: [
        `👤 **From:** <@${s.authorId}>`,
        `📌 **Status:** ${st.label}`,
        votes ? `🗳️ **Votes:** ${UP} ${votes.up} · ${DOWN} ${votes.down}` : null,
        s.note ? `📝 **Staff note:** ${s.note}${s.by ? ` (<@${s.by}>)` : ''}` : null,
      ].filter(Boolean),
      footer: s.status === 'open' ? `Vote with ${UP} / ${DOWN} · ${config.prefix}suggest <idea> to add your own` : `Suggestion #${s.number}`,
    });
  };
  ctx.suggestionCard = card;

  ctx.command({
    name: 'suggest', category: 'General', usage: 'suggest <your idea>', description: 'post a suggestion for everyone to vote on',
    run: async ({ message, guild, args }) => {
      const o = opts();
      if (!o.enabled) return message.reply('Suggestions are turned off on this server.');
      const text = args.join(' ').trim().slice(0, 1500);
      if (text.length < 5) return message.reply(`Usage: \`${config.prefix}suggest <your idea>\` (at least a few words).`);
      const channel = ctx.findChannel(guild, o.channel);
      if (!channel) return message.reply(`There's no ${ctx.channelLabel(guild, o.channel)} channel yet. Staff can create one, or pick one with \`${config.prefix}set suggestionschannel #channel\`.`);
      const key = `${guild.id}:${message.author.id}`;
      const wait = o.cooldownSeconds * 1000 - (clock() - (last.get(key) ?? 0));
      if (wait > 0 && !ctx.isExempt?.(message.member)) return message.reply(`You can suggest again in ${Math.ceil(wait / 1000)}s.`);
      const number = (store.data.next[guild.id] ?? 0) + 1;
      const s = { guildId: guild.id, number, channelId: channel.id, messageId: null, authorId: message.author.id, text, status: 'open', note: null, by: null, at: clock() };
      const sent = await client.channels.send(channel.id, { embeds: [card(s)] }).catch(() => null);
      if (!sent) return message.reply(`I couldn't post in <#${channel.id}>. The Bot role needs Send messages and Embed links there.`);
      for (const e of [UP, DOWN]) await sent.react?.(e).catch(() => {});
      s.messageId = sent.id;
      store.data.next[guild.id] = number;
      store.data.items[`${guild.id}:${number}`] = s;
      store.save();
      last.set(key, clock());
      if (channel.id !== message.channelId) await message.reply(`💡 Posted as **suggestion #${number}** in <#${channel.id}>.`);
    },
  });

  ctx.command({
    name: 'suggestion', category: 'Moderation', perm: P.ManageMessages, usage: 'suggestion <approve|deny|consider|done|open> <number> [note]',
    description: 'answer a suggestion: updates its card and tells the author',
    run: async ({ message, guild, args }) => {
      const action = (args[0] ?? '').toLowerCase();
      const number = Number.parseInt(args[1], 10);
      if (!STATUSES[action] || !Number.isInteger(number)) return message.reply(`Usage: \`${config.prefix}suggestion <approve|deny|consider|done|open> <number> [note]\``);
      const s = store.data.items[`${guild.id}:${number}`];
      if (!s) return message.reply(`There's no suggestion #${number} here.`);
      s.status = action;
      s.note = args.slice(2).join(' ').trim().slice(0, 500) || null;
      s.by = message.author.id;
      store.save();
      const msg = await client.channels.fetchMessage(s.channelId, s.messageId).catch(() => null);
      const votes = msg ? voteCounts(msg) : null;
      if (msg) await msg.edit({ embeds: [card(s, votes)] }).catch(() => {});
      const user = await client.users?.resolve?.(s.authorId).catch(() => null);
      const st = STATUSES[action];
      await user?.send?.(`${st.icon} Your suggestion #${number} in **${guild.name}** is now **${st.label}**.${s.note ? `\n📝 ${s.note}` : ''}\n> ${s.text.slice(0, 300)}`).catch(() => {});
      await message.reply(`${st.icon} Suggestion #${number} is now **${st.label}**${votes ? ` (${UP} ${votes.up} · ${DOWN} ${votes.down})` : ''}.${msg ? '' : ' ⚠️ Its message is gone, so only the record changed.'}`);
    },
  });
}
