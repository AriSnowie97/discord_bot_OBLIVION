import { GuildMember, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { formatDurationUk, parseTimeoutDurationSeconds } from '../utils/duration';
import { BotCommand } from './types';

const DURATION_SUGGESTIONS = [
  { name: '10 хвилин (10m)', value: '10m' },
  { name: '30 хвилин (30m)', value: '30m' },
  { name: '1 година (1h)', value: '1h' },
  { name: '6 годин (6h)', value: '6h' },
  { name: '12 годин (12h)', value: '12h' },
  { name: '1 день (1d)', value: '1d' },
  { name: '7 днів (7d)', value: '7d' },
];

export const muteCommand: BotCommand = {
  access: 'staff',
  data: new SlashCommandBuilder()
    .setName('mute')
    .setDescription('Видати таймаут учаснику сервера')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Учасник, якому потрібно видати таймаут').setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('duration')
        .setDescription('Тривалість (наприклад: 10m, 1h, 1d, 1h30m, 30хв)')
        .setAutocomplete(true)
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt.setName('reason').setDescription('Причина таймауту').setMaxLength(300).setRequired(false)
    ),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused().toLowerCase();
    const filtered = DURATION_SUGGESTIONS.filter(
      (s) => s.name.toLowerCase().includes(focused) || s.value.includes(focused)
    );
    await interaction.respond(filtered.slice(0, 25));
  },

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
    const rawDuration = interaction.options.getString('duration', true);
    const reason = interaction.options.getString('reason')?.trim() || ctx.locale.t('moderation.defaultReason');

    if (targetUser.id === interaction.user.id) {
      await interaction.editReply({ content: ctx.locale.t('moderation.cannotModerateSelf') });
      return;
    }

    const durationSec = parseTimeoutDurationSeconds(rawDuration);
    if (!durationSec) {
      await interaction.editReply({ content: ctx.locale.t('moderation.invalidDuration') });
      return;
    }

    let targetMember: GuildMember;
    try {
      targetMember = await interaction.guild.members.fetch(targetUser.id);
    } catch {
      await interaction.editReply({ content: ctx.locale.t('common.userNotFound') });
      return;
    }

    const moderator = interaction.member as GuildMember;
    const moderatorHigher =
      interaction.guild.ownerId === moderator.id ||
      moderator.roles.highest.position > targetMember.roles.highest.position;

    if (!targetMember.moderatable || !moderatorHigher) {
      await interaction.editReply({
        content: ctx.locale.t('moderation.cannotModerateTarget', { userId: targetUser.id }),
      });
      return;
    }

    await targetMember.timeout(durationSec * 1000, `${reason} (модератор: ${interaction.user.tag})`);

    const durationText = formatDurationUk(durationSec);

    await ctx.moderationRepo.recordInfraction({
      guildId: interaction.guild.id,
      userDiscordId: targetUser.id,
      moderatorId: interaction.user.id,
      infractionType: 'MUTE',
      reason,
      durationSec,
      channelId: interaction.channelId,
    });

    await ctx.logService.send('moderation', {
      title: ctx.locale.t('logs.muteTitle'),
      color: 0xed4245,
      fields: [
        { name: 'Учасник', value: `<@${targetUser.id}> (\`${targetUser.tag}\`)`, inline: true },
        { name: 'Модератор', value: `<@${interaction.user.id}>`, inline: true },
        { name: 'Тривалість', value: durationText, inline: true },
        { name: 'Причина', value: reason, inline: false },
      ],
    });

    await interaction.editReply({
      content: ctx.locale.t('moderation.muteSuccess', {
        userId: targetUser.id,
        duration: durationText,
        reason,
      }),
    });
  },
};
