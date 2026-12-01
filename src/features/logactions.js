// Reaction "buttons" on log cards. Outpost has no message buttons, so staff react instead:
// 🗑️ delete the message, ⏱️ time out 1h, 👢 kick, 🔨 ban. The bot checks the reactor's own permissions.
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { JsonFile } from '../jsonfile.js';

export const ACTIONS = {
  '🗑️': { perm: 'ManageMessages', label: 'deleted the message' },
  '⏱️': { perm: 'ModerateMembers', capability: 'moderatable', label: 'timed out (1h)' },
  '👢': { perm: 'KickMembers', capability: 'kickable', label: 'kicked' },
  '🔨': { perm: 'BanMembers', capability: 'bannable', label: 'banned' },
};
const MAX_TRACKED = 500;
const strip = (e) => e.replace(/️/g, ''); // some clients drop the emoji variation selector

export function setupLogActions(ctx) {
  const { client, config, PermissionFlags: P } = ctx;
  const store = new JsonFile(join(ctx.dataDir, 'logactions.json'), { cards: {} });

  /** Adds the reaction controls to a log card. info: { guildId, targetId, channelId?, messageId? } */
  ctx.attachActions = async (logMsg, info, emojis = Object.keys(ACTIONS)) => {
    if (!logMsg?.id || !logMsg.react) return;
    const list = info.messageId ? emojis : emojis.filter((e) => e !== '🗑️');
    store.data.cards[logMsg.id] = { ...info, at: Date.now() };
    const ids = Object.keys(store.data.cards);
    for (const old of ids.slice(0, Math.max(0, ids.length - MAX_TRACKED))) delete store.data.cards[old];
    store.save();
    for (const e of list) await logMsg.react(e).catch(() => {});
  };

  client.on(Events.MessageReactionAdd, async (p) => {
    if (p.userId === client.user.id) return;
    const card = store.data.cards[p.messageId];
    if (!card) return;
    const emoji = Object.keys(ACTIONS).find((e) => strip(e) === strip(p.emoji?.name ?? ''));
    if (!emoji) return;
    const guild = client.guilds.get(card.guildId);
    if (!guild) return;
    const logMsg = await client.channels.fetchMessage(p.channelId, p.messageId).catch(() => null);
    const undoReaction = () => logMsg?.removeReaction?.(emoji, p.userId).catch(() => {});
    const say = async (text) => {
      const m = await client.channels.send(p.channelId, text).catch(() => null);
      ctx.autoDelete(m, config.autoDelete?.actionNoticeSeconds ?? 15);
    };

    try {
      const moderator = await guild.members.resolve(p.userId).catch(() => null);
      const def = ACTIONS[emoji];
      if (!moderator || !moderator.permissions.has(P[def.perm])) {
        await undoReaction();
        return say(`<@${p.userId}> you don't have permission to do that.`);
      }
      const reason = `Log action by ${moderator.user?.username ?? moderator.id}`;

      if (emoji === '🗑️') {
        const msg = await client.channels.fetchMessage(card.channelId, card.messageId).catch(() => null);
        if (!msg) return say('That message is already gone.');
        ctx.markBotDeleted(msg.id);
        await msg.delete();
      } else {
        const target = await guild.members.resolve(card.targetId).catch(() => null);
        if (!target) {
          // Gone already (spam-and-leave). A ban still works by user ID and stops them coming back;
          // there's nobody to time out or kick, and no roles left to compare ranks with.
          if (emoji !== '🔨') { await undoReaction(); return say("That user isn't in the server any more. Use 🔨 to ban them so they can't come back."); }
          if (card.targetId === guild.ownerId || card.targetId === moderator.id) { await undoReaction(); return say("⚠️ You can't ban that user."); }
          await guild.ban(card.targetId, { reason });
          ctx.cases?.add(guild.id, { userId: card.targetId, type: 'ban', moderatorId: moderator.id, reason: `${reason} (after they left)` });
          return say(`✅ <@${p.userId}> banned <@${card.targetId}>, who had already left. They can't rejoin.`);
        }
        const err = await ctx.canAct(guild, moderator, target, def.capability);
        if (err) { await undoReaction(); return say(`⚠️ ${err}`); }
        if (emoji === '⏱️') await target.timeout(60 * 60e3, reason);
        else if (emoji === '👢') await target.kick(reason);
        else await target.ban({ reason });
        const type = { '⏱️': 'timeout', '👢': 'kick', '🔨': 'ban' }[emoji];
        ctx.cases?.add(guild.id, { userId: target.id, type, moderatorId: moderator.id, reason, duration: type === 'timeout' ? '1h' : undefined });
      }
      await say(`✅ <@${p.userId}> ${def.label}${card.targetId ? ` for <@${card.targetId}>` : ''}.`);
    } catch (err) {
      console.warn(`[logactions] ${err.message}`);
      await undoReaction();
      await say(`⚠️ Couldn't do that: ${err.message}`);
    }
  });
}
