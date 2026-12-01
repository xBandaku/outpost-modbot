// !report: members flag a message (reply to it) or a person for staff. The report goes to #automod-log
// with a jump link and the same reaction controls as other log cards. The command itself is deleted at once,
// and the reporter is thanked by DM, so nobody in the channel sees who reported.
const quote = (text, max = 700) => (text ? `> ${text.slice(0, max).replace(/\n/g, '\n> ')}` : '*(no text)*');

export function setupReport(ctx) {
  const { client, config } = ctx;
  const cfg = ctx.live(() => ({ enabled: true, cooldownSeconds: 60, channel: config.channels.automodLog, ...(config.report ?? {}) }));
  const lastReport = new Map(); // reporterId -> time, to stop report spam

  async function repliedTo(message) {
    if (message.referencedMessage) return message.referencedMessage;
    const ref = message.messageReference;
    if (!ref?.messageId) return null;
    return client.channels.fetchMessage(ref.channelId ?? message.channelId, ref.messageId).catch(() => null);
  }

  /** Evidence: the reported person's recent messages in that channel (newest last), as short quoted lines. */
  async function recentFrom(guild, channelId, userId, skipId, max = 8) {
    try {
      const ch = guild.channels?.get?.(channelId) ?? (await client.channels.resolve(channelId));
      const page = await ch?.messages?.fetch?.({ limit: 50 });
      return [...(page?.values?.() ?? [])]
        .filter((m) => m.author?.id === userId && m.id !== skipId)
        .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
        .slice(-max)
        .map((m) => {
          const at = m.createdAt ?? (m.timestamp ? new Date(m.timestamp) : null);
          const text = (m.content || (m.attachments?.size ? '[attachment]' : '[embed or sticker]')).replace(/\s+/g, ' ').slice(0, 140);
          return `${at && !isNaN(at) ? `<t:${Math.floor(at.getTime() / 1000)}:t> ` : ''}${text}`;
        });
    } catch {
      return []; // no Read Message History there: the report still goes through
    }
  }
  ctx.reportEvidence = recentFrom;

  ctx.command({
    name: 'report', category: 'General', usage: 'report [@user] reason',
    description: 'privately report a message (reply to it) or a member to staff',
    run: async ({ message, guild, moderator: reporter, args }) => {
      if (!cfg.enabled) return;
      ctx.markBotDeleted(message.id);
      await message.delete().catch(() => {}); // hide who reported, straight away
      const tell = async (text) => {
        const ok = await message.author.send(text).then(() => true).catch(() => false);
        if (!ok) ctx.autoDelete(await client.channels.send(message.channelId, `<@${reporter.id}> ${text}`).catch(() => null), 8);
      };

      const wait = cfg.cooldownSeconds * 1e3 - (Date.now() - (lastReport.get(reporter.id) ?? 0));
      if (wait > 0) return tell(`Please wait ${Math.ceil(wait / 1e3)}s before sending another report.`);

      const reported = await repliedTo(message);
      let targetId = reported?.author?.id;
      let reason = args.join(' ');
      if (!reported) {
        targetId = ctx.targetId(message, args[0]);
        reason = args.slice(1).join(' ');
      }
      if (!targetId) return tell(`To report, **reply** to the message with \`${config.prefix}report reason\`, or use \`${config.prefix}report @user reason\`.`);
      if (targetId === reporter.id) return tell("You can't report yourself.");
      if (targetId === client.user.id) return tell("You can't report me. Message a staff member instead.");
      reason = reason.trim() || 'No reason given';

      const target = await guild.members.resolve(targetId).catch(() => null);
      const targetUser = target?.user ?? (await ctx.resolveUser(guild, targetId));
      const details = [`📝 **Reason:** ${reason.slice(0, 500)}`];
      if (reported) details.push(`💬 **Message:**\n${quote(reported.content)}`);
      const evidenceIn = reported?.channelId ?? message.channelId;
      const evidence = await recentFrom(guild, evidenceIn, targetId, reported?.id);
      if (evidence.length) details.push(`🧾 **Their recent messages in <#${evidenceIn}>** (newest last):\n${evidence.map((e) => `> ${e}`).join('\n')}`);
      details.push(`🙋 **Reported by:** <@${reporter.id}>`, `🎛️ React to act: ${reported ? '🗑️ delete · ' : ''}⏱️ timeout 1h · 👢 kick · 🔨 ban`);
      const where = reported ? ` ${ctx.jumpLink(guild.id, reported.channelId ?? message.channelId, reported.id)}` : '';
      const logMsg = await ctx.log(guild, cfg.channel, ctx.card({
        kind: 'automod', title: `🚩 Report${reported ? ': message' : ': member'}`, author: targetUser ?? undefined,
        summary: `<@${targetId}> was reported in <#${message.channelId}>.${where}`,
        details, footer: `Reported user ID ${targetId} · Reporter ID ${reporter.id}`,
      }));
      if (!logMsg) return tell("Sorry, I couldn't reach the staff team. Please message a moderator directly.");
      await ctx.attachActions?.(logMsg, {
        guildId: guild.id, targetId,
        channelId: reported ? (reported.channelId ?? message.channelId) : undefined,
        messageId: reported?.id,
      });
      lastReport.set(reporter.id, Date.now());
      ctx.stat?.('report');
      await tell('🚩 Thanks, your report was sent to the staff team. Only staff can see it.');
    },
  });
}
