import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { BotCommand } from './types';

export const unlinkCommand: BotCommand = {
  access: 'player',
  data: new SlashCommandBuilder()
    .setName('unlink')
    .setDescription("Зняти прив'язку вашого Discord від Minecraft-акаунту"),

  async execute(interaction, ctx) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const removed = await ctx.linkRepo.deleteByDiscordId(interaction.user.id);
    if (!removed) {
      await interaction.editReply({ content: ctx.locale.t('link.notLinked') });
      return;
    }

    try {
      await ctx.syncEventRepo.enqueueBotRequest('UNLINK_FROM_DISCORD', {
        discordId: removed.discordId,
        mcUuid: removed.mcUuid,
        mcName: removed.mcName,
      });
    } catch (err) {
      console.warn('[/unlink] Failed to notify plugin:', err);
    }

    await ctx.syncService.syncMember(interaction.user.id, "Відв'язка гравцем у Discord (/unlink)", {
      logChanges: true,
    });

    await ctx.logService.send('sync', {
      title: ctx.locale.t('logs.linkRemovedTitle'),
      color: 0xed4245,
      fields: [
        { name: 'Discord', value: `<@${removed.discordId}>`, inline: true },
        { name: 'Minecraft', value: `\`${removed.mcName}\``, inline: true },
        { name: 'Джерело', value: 'Discord (/unlink)', inline: true },
      ],
    });

    await interaction.editReply({
      content: ctx.locale.t('link.unlinkedSuccess', { mcNick: removed.mcName }),
    });
  },
};
