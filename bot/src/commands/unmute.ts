import { GuildMember, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { BotCommand } from './types';

export const unmuteCommand: BotCommand = {
  access: 'staff',
  data: new SlashCommandBuilder()
    .setName('unmute')
    .setDescription('Зняти таймаут з учасника сервера')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Учасник, з якого потрібно зняти таймаут').setRequired(true)
    )
    .addStringOption((opt) =>
      opt.setName('reason').setDescription('Причина зняття таймауту').setMaxLength(300).setRequired(false)
    ),

  async execute(interaction, ctx) {
    if (!interaction.guild || !interaction.member) {
      await interaction.reply({
        content: ctx.locale.t('common.guildOnly'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const targetUser = interaction.options.getUser('user', true);
    const reason = interaction.options.getString('reason')?.trim() || ctx.locale.t('moderation.defaultReason');

    let targetMember: GuildMember;
    try {
      targetMember = await interaction.guild.members.fetch(targetUser.id);
    } catch {
      await interaction.editReply({ content: ctx.locale.t('common.userNotFound') });
      return;
    }

    if (!targetMember.isCommunicationDisabled()) {
      await interaction.editReply({
        content: ctx.locale.t('moderation.notMuted', { userId: targetUser.id }),
      });
      return;
    }

    if (!targetMember.moderatable) {
      await interaction.editReply({
        content: ctx.locale.t('moderation.cannotModerateTarget', { userId: targetUser.id }),
      });
      return;
    }

    await targetMember.timeout(null, `${reason} (модератор: ${interaction.user.tag})`);

    await ctx.moderationRepo.recordInfraction({
      guildId: interaction.guild.id,
      userDiscordId: targetUser.id,
      moderatorId: interaction.user.id,
      infractionType: 'UNMUTE',
      reason,
      channelId: interaction.channelId,
    });

    await ctx.logService.send('moderation', {
      title: ctx.locale.t('logs.unmuteTitle'),
      color: 0x57f287,
      fields: [
        { name: 'Учасник', value: `<@${targetUser.id}> (\`${targetUser.tag}\`)`, inline: true },
        { name: 'Модератор', value: `<@${interaction.user.id}>`, inline: true },
        { name: 'Причина', value: reason, inline: false },
      ],
    });

    await interaction.editReply({
      content: ctx.locale.t('moderation.unmuteSuccess', {
        userId: targetUser.id,
        reason,
      }),
    });
  },
};
