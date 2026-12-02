// AI chat (like MEE6's): the bot answers when someone @mentions it, or in channels staff pick.
// Off by default. It needs an API key (AI_CHAT_API_KEY in .env) and every reply costs money with a
// paid provider, so there's a per-user cooldown and a daily cap per server.
// Safety: only messages automod let through are seen; banned words are never sent; replies can't ping anyone.
import { PermissionFlags } from '@fluxerjs/core';
import { createChatProvider, chatKey, sanitizeReply } from '../aichat.js';
import { findBannedWord } from '../automod.js';

export const AICHAT_DEFAULTS = {
  enabled: false, provider: 'anthropic', model: 'claude-haiku-5-5', baseUrl: null, channels: [],
  respondToMentions: true, cooldownSeconds: 20, maxRepliesPerDay: 200, maxInputLength: 1000, maxTokens: 400,
};

export function setupAiChat(ctx, { provider: injected, env = process.env } = {}) {
  const { client, config } = ctx;
  const opts = ctx.live(() => ({ ...AICHAT_DEFAULTS, ...(config.aiChat ?? {}) }));
  const lastReply = new Map(); // `${guildId}:${userId}` -> time
  const daily = new Map(); // guildId -> { day, used }
  const providers = new Map();

  const keyFor = () => chatKey(opts.provider, env);
  const ready = () => !!injected || !!keyFor() || (opts.provider === 'openai' && /^https?:\/\/(localhost|127\.)/.test(opts.baseUrl ?? ''));
  function providerFor() {
    if (injected) return injected;
    const id = `${opts.provider}|${opts.model}|${opts.baseUrl}`;
    if (!providers.has(id)) providers.set(id, createChatProvider({ provider: opts.provider, model: opts.model, baseUrl: opts.baseUrl, apiKey: keyFor(), maxTokens: opts.maxTokens }));
    return providers.get(id);
  }

  function takeBudget(guildId, now = new Date()) {
    const day = now.toISOString().slice(0, 10);
    const b = daily.get(guildId);
    if (!b || b.day !== day) daily.set(guildId, { day, used: 0 });
    const cur = daily.get(guildId);
    if (cur.used >= opts.maxRepliesPerDay) return false;
    cur.used++;
    return true;
  }

  /** Whether this message is for the AI, and the text to send (mention removed). */
  function wants(message) {
    if (!opts.enabled || !message.guildId || message.author?.bot) return null;
    const content = message.content ?? '';
    if (!content.trim() || ctx.isCommand(content)) return null;
    const botId = client.user?.id;
    const mentioned = botId && new RegExp(`<@!?${botId}>`).test(content);
    const channel = message.channel ?? client.channels?.get?.(message.channelId);
    const inChannel = (opts.channels ?? []).some((c) => c === message.channelId || c.toLowerCase?.() === channel?.name?.toLowerCase());
    if (!inChannel && !(opts.respondToMentions && mentioned)) return null;
    const text = content.replace(new RegExp(`<@!?${botId}>`, 'g'), '').trim();
    return text ? text.slice(0, opts.maxInputLength) : null;
  }

  async function handle(message, member) {
    const text = wants(message);
    if (!text || !ready()) return false;
    const key = `${message.guildId}:${message.author.id}`;
    const now = Date.now();
    if (now - (lastReply.get(key) ?? 0) < opts.cooldownSeconds * 1e3 && !ctx.isExempt?.(member)) return false;
    if (findBannedWord(text, config.automod?.bannedWords ?? [])) return false;
    if (!takeBudget(message.guildId)) return false;
    lastReply.set(key, now);
    let reply;
    try {
      const msgs = [];
      const ref = message.referencedMessage;
      if (ref?.author?.id === client.user?.id && ref.content) msgs.push({ role: 'user', content: '(earlier)' }, { role: 'assistant', content: ref.content.slice(0, 1000) });
      msgs.push({ role: 'user', content: `<message from="${(member?.displayName ?? message.author.username ?? 'someone').replace(/[<>"]/g, '')}">${text}</message>` });
      reply = sanitizeReply(await providerFor()(msgs));
    } catch (err) {
      console.warn(`[aichat] ${err.message}`);
      return false;
    }
    if (!reply || findBannedWord(reply, config.automod?.bannedWords ?? [])) return false;
    ctx.stat?.('aichat');
    await message.reply(reply).catch((e) => console.warn(`[aichat] reply failed: ${e.message}`));
    return true;
  }

  ctx.aiChat = { handle, wants, ready, takeBudget };

  // index.js calls this for ordinary messages, after automod passed them and when they aren't commands.
  ctx.onChatMessage = (message, guild, member) => (wants(message) ? handle(message, member) : false);

  ctx.command({
    name: 'aichat', category: 'Setup', perm: PermissionFlags.ManageGuild, usage: 'aichat on|off|status|channels [#ch...]',
    description: 'AI chat replies (needs an API key; costs money)',
    run: async ({ message, guild, args }) => {
      const sub = args[0]?.toLowerCase() ?? 'status';
      if (sub === 'on') {
        if (!ready()) return message.reply('AI chat needs an API key first: put `AI_CHAT_API_KEY=...` in the bot\'s `.env` and restart. With Anthropic or OpenAI every reply costs a little money (capped by `aiChat.maxRepliesPerDay`).');
        ctx.settings.set(guild.id, 'aiChat.enabled', true, { by: message.author?.id, channelId: message.channelId, source: '!aichat' });
        return message.reply(`🤖 AI chat is **on**. I answer when mentioned${opts.channels.length ? ` and in ${opts.channels.map((c) => (/^\d+$/.test(c) ? `<#${c}>` : `#${c}`)).join(', ')}` : ''}. Cooldown ${opts.cooldownSeconds}s per person, up to ${opts.maxRepliesPerDay} replies a day.`);
      }
      if (sub === 'off') {
        ctx.settings.set(guild.id, 'aiChat.enabled', false, { by: message.author?.id, channelId: message.channelId, source: '!aichat' });
        return message.reply('🤖 AI chat is **off**.');
      }
      if (sub === 'channels') {
        const ids = args.slice(1).map((a) => a.match(/^<#(\d+)>$/)?.[1]).filter(Boolean);
        if (args.length > 1 && !ids.length && args[1]?.toLowerCase() !== 'none') return message.reply(`Usage: \`${config.prefix}aichat channels #chat #ask-the-bot\` or \`${config.prefix}aichat channels none\``);
        if (ids.some((id) => !guild.channels.get?.(id))) return message.reply("One of those channels isn't in this server.");
        ctx.settings.set(guild.id, 'aiChat.channels', ids, { by: message.author?.id, channelId: message.channelId, source: '!aichat' });
        return message.reply(ids.length ? `🤖 I'll also answer every message in ${ids.map((i) => `<#${i}>`).join(', ')} (when AI chat is on).` : '🤖 No AI channels; I only answer when mentioned.');
      }
      const used = daily.get(guild.id)?.day === new Date().toISOString().slice(0, 10) ? daily.get(guild.id).used : 0;
      return message.reply([
        `🤖 AI chat is **${opts.enabled ? 'on' : 'off'}**${ready() ? '' : ' (no API key set, so it can\'t be turned on)'}.`,
        `Provider: ${opts.provider} · model ${opts.model}${opts.baseUrl ? ` · ${opts.baseUrl}` : ''}`,
        `Answers: ${opts.respondToMentions ? 'when mentioned' : 'not on mentions'}${opts.channels.length ? ` + in ${opts.channels.map((c) => (/^\d+$/.test(c) ? `<#${c}>` : `#${c}`)).join(', ')}` : ''}`,
        `Limits: ${opts.cooldownSeconds}s per person · ${used}/${opts.maxRepliesPerDay} replies today`,
      ].join('\n'));
    },
  });
}
