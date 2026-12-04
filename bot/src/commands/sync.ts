import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { BotCommand } from './types';

export const syncCommand: BotCommand = {
  access: 'staff',
  data: new SlashCommandBuilder()
    .setName('sync')
    .setDescription('Примусово синхронізувати ролі, нік і статус гравця (або всіх гравців)')
    .addUserOption((opt) =>
      opt
        .setName('user')
        .setDescription('Учасник Discord (якщо не вказати — пересинхронізує всіх)')
        .setRequired(false)
    ),

  async execute(interaction, ctx) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const targetUser = interaction.options.getUser('user');
    const timeoutMs = ctx.configManager.config.linking.pluginRequestTimeoutSeconds * 1000;

    if (targetUser) {
      const linked = await ctx.linkRepo.findByDiscordId(targetUser.id);
      if (linked) {
        // Ask Velocity plugin to pull fresh LuckPerms groups (including auditing temp nodes)
        await ctx.syncEventRepo.sendAndAwaitRequest(
          'REQUEST_PLAYER_SYNC',
          { mcUuid: linked.mcUuid, discordId: targetUser.id },
          timeoutMs
        );
      }

      const result = await ctx.syncService.syncMember(
        targetUser.id,
        `Ручна синхронізація (/sync від ${interaction.user.tag})`,
        { logChanges: true }
      );

      if (!result.linked) {
        await interaction.editReply({
          content: ctx.locale.t('sync.singleNotLinked', { discordId: targetUser.id }),
        });
        return;
      }

      await interaction.editReply({
        content: ctx.locale.t('sync.singleSuccess', {
          discordId: targetUser.id,
          mcNick: result.mcName ?? linked?.mcName ?? '—',
          added: result.added.length,
          removed: result.removed.length,
          nickChanged: result.nickChanged ? ctx.locale.t('common.yes') : ctx.locale.t('common.no'),
        }),
      });
      return;
    }

    // Full resync
    await interaction.editReply({ content: ctx.locale.t('sync.fullStarted') });

    // Request plugin refresh first (wait up to timeoutMs so LuckPerms state is fresh)
    await ctx.syncEventRepo.sendAndAwaitRequest('REQUEST_FULL_REFRESH', {}, timeoutMs);

    const summary = await ctx.syncService.fullResync({ triggerPluginRefresh: false });
    await interaction.editReply({
      content: ctx.locale.t('sync.fullSuccess', {
        total: summary.total,
        updated: summary.updated,
        errors: summary.errors,
      }),
    });
  },
};
