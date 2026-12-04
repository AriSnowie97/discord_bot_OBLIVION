import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { BotCommand } from './types';

export const linkCommand: BotCommand = {
  access: 'player',
  data: new SlashCommandBuilder()
    .setName('link')
    .setDescription("Отримати 6-значний код для прив'язки Minecraft-акаунту OBLIVION"),

  async execute(interaction, ctx) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const existing = await ctx.linkRepo.findByDiscordId(interaction.user.id);
    if (existing) {
      await interaction.editReply({
        content: ctx.locale.t('link.alreadyLinked', {
          mcNick: existing.mcName,
          mcUuid: existing.mcUuid,
        }),
      });
      return;
    }

    const { codeLength, codeTtlMinutes } = ctx.configManager.config.linking;
    const code = await ctx.linkRepo.createLinkCode(interaction.user.id, codeLength, codeTtlMinutes);

    const embed = new EmbedBuilder()
      .setTitle(ctx.locale.t('link.codeGeneratedTitle'))
      .setDescription(
        ctx.locale.t('link.codeGeneratedDesc', {
          code,
          minutes: codeTtlMinutes,
        })
      )
      .setColor(0x5865f2)
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  },
};
