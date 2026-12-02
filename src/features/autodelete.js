// Auto-delete picker: after !setup and !autosetup the bot asks how long its command replies should stay.
// The person who ran setup reacts with a choice; it's saved as this server's autodelete setting
// (`!set autodelete <seconds>` does the same any time, 0 = keep replies).
import { Events } from '@fluxerjs/core';

export const CHOICES = [
  { emoji: '1️⃣', seconds: 10, label: '10 seconds' },
  { emoji: '2️⃣', seconds: 30, label: '30 seconds' },
  { emoji: '3️⃣', seconds: 60, label: '1 minute' },
  { emoji: '4️⃣', seconds: 300, label: '5 minutes' },
  { emoji: '⏹️', seconds: 0, label: 'never (keep replies)' },
];
const strip = (s) => String(s ?? '').replace(/️/g, '');
const PICK_MS = 3 * 60e3;
export const describeSeconds = (s) => (!s ? 'kept (never deleted)' : s % 60 === 0 ? `deleted after ${s / 60} minute${s === 60 ? '' : 's'}` : `deleted after ${s} seconds`);

export function setupAutoDeletePicker(ctx) {
  const { client, config } = ctx;
  const pending = new Map(); // picker message id -> { guildId, userId, channelId, timer }

  /** Posts the picker in a channel for one person. Returns the picker message (or null). */
  async function offer(guild, channelId, userId) {
    const current = Number(config.autoDelete?.commandReplySeconds ?? 0);
    const sent = await client.channels.send(channelId, { embeds: [ctx.card({
      kind: 'info', title: '🧹 Auto-delete bot replies?',
      summary: `Right now command replies are **${describeSeconds(current)}**${config.autoDelete?.deleteCommand && current ? ' (the `!command` message too)' : ''}. Pick how long they should stay:`,
      details: [CHOICES.map((c) => `${c.emoji} ${c.label}${c.seconds === current ? ' ← current' : ''}`).join('\n'),
        `Only <@${userId}> can pick; this closes in 3 minutes. Change it any time with \`${config.prefix}set autodelete <seconds>\`. Some replies are always kept (help pages, settings, cases…).`],
    })] }).catch(() => null);
    if (!sent) return null;
    for (const c of CHOICES) await sent.react?.(c.emoji).catch(() => {});
    const timer = setTimeout(() => pending.delete(sent.id), PICK_MS);
    timer.unref?.();
    pending.set(sent.id, { guildId: guild.id, userId, channelId, timer });
    return sent;
  }
  ctx.offerAutoDelete = offer;

  async function pick(r) {
    const p = pending.get(r.messageId);
    if (!p || r.userId !== p.userId) return null;
    const choice = CHOICES.find((c) => strip(c.emoji) === strip(r.emoji?.name));
    if (!choice) return null;
    pending.delete(r.messageId);
    clearTimeout(p.timer);
    ctx.settings?.set(p.guildId, 'autoDelete.commandReplySeconds', choice.seconds, { by: r.userId, source: 'setup' });
    const msg = await client.channels.fetchMessage(p.channelId, r.messageId).catch(() => null);
    await msg?.edit?.({ embeds: [ctx.card({
      kind: 'create', title: '🧹 Auto-delete saved',
      summary: `Bot command replies are now **${describeSeconds(choice.seconds)}**. Change it with \`${config.prefix}set autodelete <seconds>\`.`,
    })] }).catch(() => {});
    return choice.seconds;
  }
  ctx.pickAutoDelete = pick;
  client.on?.(Events.MessageReactionAdd, (r) => { pick(r).catch(() => {}); });
}
