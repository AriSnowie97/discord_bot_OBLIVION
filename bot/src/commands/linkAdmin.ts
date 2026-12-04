import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { BotCommand } from './types';

export const linkAdminCommand: BotCommand = {
  access: 'admin',
  data: new SlashCommandBuilder()
    .setName('link-admin')
    .setDescription("Керування прив'язками акаунтів (лише для адміністраторів)")
    .addSubcommand((sub) =>
      sub
        .setName('force')
        .setDescription("Примусово прив'язати Discord-користувача до Minecraft-ніка")
        .addUserOption((opt) =>
          opt.setName('user').setDescription('Користувач Discord').setRequired(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('nick')
            .setDescription('Нікнейм гравця в Minecraft')
            .setRequired(true)
            .setMinLength(2)
            .setMaxLength(32)
        )
        .addBooleanOption((opt) =>
          opt
            .setName('overwrite')
            .setDescription("Перезаписати існуючу прив'язку, якщо є (за замовчуванням: ні)")
            .setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription("Видалити прив'язку за Discord-користувачем або Minecraft-ніком")
        .addUserOption((opt) =>
          opt.setName('user').setDescription('Користувач Discord').setRequired(false)
        )
        .addStringOption((opt) =>
          opt
            .setName('nick')
            .setDescription('Нікнейм гравця в Minecraft')
            .setRequired(false)
            .setMinLength(2)
            .setMaxLength(32)
        )
    ),

  async execute(interaction, ctx) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'force') {
      const targetUser = interaction.options.getUser('user', true);
      const mcNick = interaction.options.getString('nick', true).trim();
      const overwrite = interaction.options.getBoolean('overwrite') ?? false;

      const timeoutMs = ctx.configManager.config.linking.pluginRequestTimeoutSeconds * 1000;
      const response = await ctx.syncEventRepo.sendAndAwaitRequest(
        'REQUEST_FORCE_LINK',
        {
          discordId: targetUser.id,
          mcNick,
          adminDiscordId: interaction.user.id,
          overwrite,
        },
        timeoutMs
      );

      if (!response) {
        await ctx.logService.send('sync', {
          title: ctx.locale.t('logs.pluginWarningTitle'),
          color: 0xfaa61a,
          description: `Таймаут запиту \`REQUEST_FORCE_LINK\` для \`${mcNick}\` (<@${targetUser.id}>).`,
        });
        await interaction.editReply({ content: ctx.locale.t('common.pluginOffline') });
        return;
      }

      if (response.status === 'FAILED') {
        const errorCode = String(response.result?.errorCode ?? '');
        if (errorCode === 'PLAYER_NOT_FOUND') {
          await interaction.editReply({
            content: ctx.locale.t('link.forcePlayerNotFound', { mcNick }),
          });
        } else {
          const reason = String(response.result?.message ?? 'Невідома помилка');
          await interaction.editReply({
            content: ctx.locale.t('link.forceAlreadyLinked', { reason }),
          });
        }
        return;
      }

      const resolvedNick = String(response.result?.mcName ?? mcNick);
      const resolvedUuid = String(response.result?.mcUuid ?? '');

      await ctx.syncService.syncMember(
        targetUser.id,
        `Примусова прив'язка адміністратором ${interaction.user.tag}`,
        { logChanges: true }
      );

      await ctx.logService.send('sync', {
        title: ctx.locale.t('logs.linkCreatedTitle'),
        color: 0x57f287,
        fields: [
          { name: 'Discord', value: `<@${targetUser.id}>`, inline: true },
          { name: 'Minecraft', value: `\`${resolvedNick}\``, inline: true },
          { name: 'UUID', value: `\`${resolvedUuid}\``, inline: false },
          { name: 'Адміністратор', value: `<@${interaction.user.id}>`, inline: true },
        ],
      });

      await interaction.editReply({
        content: ctx.locale.t('link.forceSuccess', {
          discordId: targetUser.id,
          mcNick: resolvedNick,
          mcUuid: resolvedUuid,
        }),
      });
      return;
    }

    if (subcommand === 'remove') {
      const targetUser = interaction.options.getUser('user');
      const mcNick = interaction.options.getString('nick')?.trim();

      if (!targetUser && !mcNick) {
        await interaction.editReply({ content: ctx.locale.t('link.removeNeedArg') });
        return;
      }

      const removed = targetUser
        ? await ctx.linkRepo.deleteByDiscordId(targetUser.id)
        : await ctx.linkRepo.deleteByMcName(mcNick!);

      if (!removed) {
        await interaction.editReply({ content: ctx.locale.t('link.removeNotFound') });
        return;
      }

      // Notify Velocity plugin in case the player is online
      try {
        await ctx.syncEventRepo.enqueueBotRequest('UNLINK_FROM_DISCORD', {
          discordId: removed.discordId,
          mcUuid: removed.mcUuid,
          mcName: removed.mcName,
          byAdmin: interaction.user.id,
        });
      } catch (err) {
        console.warn('[link-admin remove] Failed to notify plugin:', err);
      }

      await ctx.syncService.syncMember(
        removed.discordId,
        `Видалення прив'язки адміністратором ${interaction.user.tag}`,
        { logChanges: true }
      );

      await ctx.logService.send('sync', {
        title: ctx.locale.t('logs.linkRemovedTitle'),
        color: 0xed4245,
        fields: [
          { name: 'Discord', value: `<@${removed.discordId}>`, inline: true },
          { name: 'Minecraft', value: `\`${removed.mcName}\``, inline: true },
          { name: 'UUID', value: `\`${removed.mcUuid}\``, inline: false },
          { name: 'Адміністратор', value: `<@${interaction.user.id}>`, inline: true },
        ],
      });

      await interaction.editReply({
        content: ctx.locale.t('link.removeSuccess', {
          discordId: removed.discordId,
          mcNick: removed.mcName,
          mcUuid: removed.mcUuid,
        }),
      });
    }
  },
};
