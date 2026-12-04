import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { pluralUk } from '../utils/ukrainian';
import { BotCommand } from './types';

export const onlineCommand: BotCommand = {
  access: 'player',
  data: new SlashCommandBuilder()
    .setName('online')
    .setDescription('Показати кількість гравців онлайн на кожному сервері мережі OBLIVION'),

  async execute(interaction, ctx) {
    await interaction.deferReply();

    const [{ total, byServer }, heartbeat] = await Promise.all([
      ctx.linkRepo.getOnlineCountByServer(),
      ctx.linkRepo.getLatestPluginHeartbeat(),
    ]);

    const cfgServers = ctx.configManager.config.statusRoles.servers;
    const displayedKeys = new Set<string>();
    const lines: string[] = [];

    for (const [key, srv] of Object.entries(cfgServers)) {
      displayedKeys.add(key.toLowerCase());
      const count = byServer.get(key.toLowerCase()) ?? 0;
      lines.push(ctx.locale.t('online.serverLine', { server: srv.displayName, count }));
    }

    // Include any extra Velocity servers reporting players that aren't explicitly listed in config
    for (const [srvKey, count] of byServer.entries()) {
      if (!displayedKeys.has(srvKey)) {
        lines.push(ctx.locale.t('online.serverLine', { server: srvKey.toUpperCase(), count }));
      }
    }

    const playersWord = pluralUk(
      total,
      ctx.locale.t('presence.playersOne'),
      ctx.locale.t('presence.playersFew'),
      ctx.locale.t('presence.playersMany')
    );

    const descriptionParts = [
      ctx.locale.t('online.total', { total, playersWord }),
      '',
      ...lines,
    ];

    const isStale = !heartbeat || Date.now() - heartbeat.lastSeen.getTime() > 2 * 60 * 1000;
    if (isStale) {
      descriptionParts.push('', ctx.locale.t('online.proxyOfflineNote'));
    }

    const embed = new EmbedBuilder()
      .setTitle(ctx.locale.t('online.title'))
      .setDescription(descriptionParts.join('\n'))
      .setColor(isStale ? 0xfaa61a : 0x57f287)
      .setFooter({ text: ctx.locale.t('online.footer') })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  },
};
