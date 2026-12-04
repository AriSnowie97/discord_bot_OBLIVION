import { Message, MessageFlags, SlashCommandBuilder, TextChannel } from 'discord.js';
import { extractLinks } from '../utils/urlExtractor';
import { BotCommand } from './types';

const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000 - 60_000; // 14d minus 1m safety margin

export const purgeCommand: BotCommand = {
  access: 'staff',
  data: new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Масове видалення повідомлень у каналі (до 100, не старших за 14 днів)')
    .addIntegerOption((opt) =>
      opt
        .setName('amount')
        .setDescription('Кількість повідомлень для видалення (1–100)')
        .setMinValue(1)
        .setMaxValue(100)
        .setRequired(true)
    )
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Видалити лише повідомлення від вказаного учасника').setRequired(false)
    )
    .addBooleanOption((opt) =>
      opt.setName('bots').setDescription('Видалити лише повідомлення від ботів').setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('contains')
        .setDescription('Видалити лише повідомлення, що містять вказаний текст')
        .setRequired(false)
    )
    .addBooleanOption((opt) =>
      opt.setName('links').setDescription('Видалити лише повідомлення з посиланнями').setRequired(false)
    )
    .addBooleanOption((opt) =>
      opt.setName('attachments').setDescription('Видалити лише повідомлення з вкладеннями').setRequired(false)
    ),

  async execute(interaction, ctx) {
    if (!interaction.guild || !interaction.channel || !('bulkDelete' in interaction.channel)) {
      await interaction.reply({
        content: ctx.locale.t('common.guildOnly'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // HARD RULE (Section 3.2): /purge is completely disabled in DiscordSRV chat channels
    if (ctx.configManager.isDiscordSrvChannel(interaction.channelId)) {
      await interaction.reply({
        content: ctx.locale.t('moderation.discordSrvBlocked'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const amount = interaction.options.getInteger('amount', true);
    const filterUser = interaction.options.getUser('user');
    const filterBots = interaction.options.getBoolean('bots') ?? false;
    const filterContains = interaction.options.getString('contains')?.trim().toLowerCase() ?? null;
    const filterLinks = interaction.options.getBoolean('links') ?? false;
    const filterAttachments = interaction.options.getBoolean('attachments') ?? false;
    const skipPinned = ctx.configManager.config.purge.skipPinned;

    const hasFilters = Boolean(
      filterUser || filterBots || filterContains || filterLinks || filterAttachments
    );

    const channel = interaction.channel as TextChannel;
    const cutoffTs = Date.now() - FOURTEEN_DAYS_MS;

    const toDelete: Message[] = [];
    let skippedOldOrPinned = 0;
    let beforeId: string | undefined;
    const maxBatches = hasFilters ? 4 : 1;

    for (let batch = 0; batch < maxBatches && toDelete.length < amount; batch++) {
      const fetchLimit = hasFilters ? 100 : amount;
      const fetched = await channel.messages.fetch({ limit: fetchLimit, before: beforeId });
      if (fetched.size === 0) break;

      let reachedOldCutoff = false;
      for (const msg of fetched.values()) {
        beforeId = msg.id;

        if (msg.createdTimestamp < cutoffTs) {
          skippedOldOrPinned++;
          reachedOldCutoff = true;
          continue;
        }
        if (skipPinned && msg.pinned) {
          skippedOldOrPinned++;
          continue;
        }

        if (filterUser && msg.author.id !== filterUser.id) continue;
        if (filterBots && !msg.author.bot) continue;
        if (filterContains && !msg.content.toLowerCase().includes(filterContains)) continue;
        if (filterLinks && extractLinks(msg.content).length === 0) continue;
        if (filterAttachments && msg.attachments.size === 0) continue;

        toDelete.push(msg);
        if (toDelete.length >= amount) break;
      }

      if (reachedOldCutoff || fetched.size < fetchLimit) break;
    }

    if (toDelete.length === 0) {
      await interaction.editReply({ content: ctx.locale.t('moderation.purgeNothingFound') });
      return;
    }

    const deletedCollection = await channel.bulkDelete(toDelete, true);
    const deletedCount = deletedCollection.size;

    const activeFilters: string[] = [];
    if (filterUser) activeFilters.push(`від <@${filterUser.id}>`);
    if (filterBots) activeFilters.push('лише боти');
    if (filterContains) activeFilters.push(`містить "${filterContains}"`);
    if (filterLinks) activeFilters.push('із посиланнями');
    if (filterAttachments) activeFilters.push('із вкладеннями');

    await ctx.moderationRepo.recordInfraction({
      guildId: interaction.guildId!,
      userDiscordId: filterUser?.id ?? interaction.user.id,
      moderatorId: interaction.user.id,
      infractionType: 'PURGE',
      reason: `Видалено ${deletedCount} повідомлень${activeFilters.length ? ` (${activeFilters.join(', ')})` : ''}`,
      channelId: channel.id,
    });

    await ctx.logService.send('moderation', {
      title: ctx.locale.t('logs.purgeTitle'),
      color: 0xfaa61a,
      fields: [
        { name: 'Модератор', value: `<@${interaction.user.id}>`, inline: true },
        { name: 'Канал', value: `<#${channel.id}>`, inline: true },
        { name: 'Видалено', value: `**${deletedCount}**`, inline: true },
        ...(activeFilters.length > 0
          ? [{ name: 'Фільтри', value: activeFilters.join(', '), inline: false }]
          : []),
      ],
    });

    const skippedNote =
      skippedOldOrPinned > 0
        ? ctx.locale.t('moderation.purgeSkippedOld', { skipped: skippedOldOrPinned })
        : '';

    await interaction.editReply({
      content: ctx.locale.t('moderation.purgeSuccess', {
        deleted: deletedCount,
        skippedNote,
      }),
    });
  },
};
