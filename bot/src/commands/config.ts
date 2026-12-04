import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { formatDurationUk } from '../utils/duration';
import { BotCommand } from './types';

export const configCommand: BotCommand = {
  access: 'admin',
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('Керування конфігурацією та діагностика бота (лише для адміністраторів)')
    .addSubcommand((sub) =>
      sub.setName('reload').setDescription('Перечитати config.yml та uk.json без перезапуску бота')
    )
    .addSubcommand((sub) =>
      sub.setName('status').setDescription('Показати стан підключень та статистику бота')
    ),

  async execute(interaction, ctx) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'reload') {
      try {
        ctx.configManager.reload();
        ctx.locale.reload();
        ctx.phishingService.scheduleNextRefresh();

        let automodNote = '';
        if (interaction.guild) {
          const amStatus = await ctx.autoModService.syncNativeAutoModRule(interaction.guild);
          automodNote = `\n${amStatus}`;
        }

        await ctx.syncService.updateBotPresence();

        await interaction.editReply({
          content: ctx.locale.t('config.reloaded', { automodNote }),
        });
      } catch (err) {
        const errorText = err instanceof Error ? err.message : String(err);
        await interaction.editReply({
          content: ctx.locale.t('config.reloadFailed', { error: errorText.slice(0, 1500) }),
        });
      }
      return;
    }

    if (subcommand === 'status') {
      const [dbHealthy, heartbeat, linkedCount, onlineStats] = await Promise.all([
        ctx.db.isHealthy(),
        ctx.linkRepo.getLatestPluginHeartbeat(),
        ctx.linkRepo.getLinkedCount(),
        ctx.linkRepo.getOnlineCountByServer(),
      ]);

      const pluginAlive =
        heartbeat !== null && Date.now() - heartbeat.lastSeen.getTime() <= 2 * 60 * 1000;
      const uptimeSec = Math.floor((Date.now() - ctx.startedAt.getTime()) / 1000);

      const embed = new EmbedBuilder()
        .setTitle(ctx.locale.t('config.statusTitle'))
        .setColor(dbHealthy && pluginAlive ? 0x57f287 : 0xfaa61a)
        .setDescription(
          ctx.locale.t('config.statusDesc', {
            dbStatus: dbHealthy ? '🟢 Підключено' : '🔴 Помилка',
            pluginStatus: pluginAlive
              ? '🟢 Активний'
              : heartbeat
                ? `🟡 Останній сигнал <t:${Math.floor(heartbeat.lastSeen.getTime() / 1000)}:R>`
                : '🔴 Не підключався',
            phishingCount: ctx.phishingService.getDomainCount(),
            linkedCount,
            onlineCount: onlineStats.total,
            uptime: formatDurationUk(uptimeSec),
          })
        )
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    }
  },
};
