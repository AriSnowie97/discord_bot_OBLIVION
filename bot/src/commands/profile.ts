import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { resolveEffectiveGroups } from '../services/syncLogic';
import { BotCommand } from './types';

export const profileCommand: BotCommand = {
  access: 'player',
  data: new SlashCommandBuilder()
    .setName('profile')
    .setDescription("Показати профіль прив'язаного гравця OBLIVION")
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Учасник сервера (за замовчуванням — ви)').setRequired(false)
    ),

  async execute(interaction, ctx) {
    await interaction.deferReply();

    const targetUser = interaction.options.getUser('user') ?? interaction.user;
    const snapshot = await ctx.linkRepo.getFullSnapshotByDiscordId(targetUser.id);

    if (!snapshot) {
      const msg =
        targetUser.id === interaction.user.id
          ? ctx.locale.t('profile.notLinkedSelf')
          : ctx.locale.t('profile.notLinkedOther', { discordId: targetUser.id });
      await interaction.editReply({ content: msg });
      return;
    }

    const cfg = ctx.configManager.config;
    const { highestGroup, matchedGroups } = resolveEffectiveGroups(
      snapshot.groups,
      snapshot.primaryGroup,
      cfg
    );

    const privilegeName = highestGroup?.config.name ?? cfg.roleSync.groups['default']?.name ?? 'Гравець';
    const allGroupNames =
      matchedGroups.length > 0
        ? matchedGroups.map((g) => g.config.name).join(', ')
        : privilegeName;

    let serverDisplay = ctx.locale.t('common.offline');
    if (snapshot.currentServer) {
      const srvCfg = cfg.statusRoles.servers[snapshot.currentServer.toLowerCase()];
      serverDisplay = `🟢 ${srvCfg?.displayName ?? snapshot.currentServer.toUpperCase()}`;
    } else {
      serverDisplay = `⚪ ${ctx.locale.t('common.offline')}`;
    }

    const linkedUnix = Math.floor(snapshot.linkedAt.getTime() / 1000);

    const embed = new EmbedBuilder()
      .setTitle(ctx.locale.t('profile.title', { mcNick: snapshot.mcName }))
      .setThumbnail(targetUser.displayAvatarURL())
      .setColor(snapshot.currentServer ? 0x57f287 : 0x5865f2)
      .addFields(
        { name: ctx.locale.t('profile.fieldDiscord'), value: `<@${targetUser.id}>`, inline: true },
        { name: ctx.locale.t('profile.fieldMinecraft'), value: `\`${snapshot.mcName}\``, inline: true },
        { name: ctx.locale.t('profile.fieldPrivilege'), value: privilegeName, inline: true },
        { name: ctx.locale.t('profile.fieldServer'), value: serverDisplay, inline: true },
        { name: ctx.locale.t('profile.fieldLinkedAt'), value: `<t:${linkedUnix}:f> (<t:${linkedUnix}:R>)`, inline: true },
        { name: ctx.locale.t('profile.fieldUuid'), value: `\`${snapshot.mcUuid}\``, inline: false }
      )
      .setTimestamp();

    if (matchedGroups.length > 1) {
      embed.addFields({
        name: ctx.locale.t('profile.fieldGroups'),
        value: allGroupNames,
        inline: false,
      });
    }

    await interaction.editReply({ embeds: [embed] });
  },
};
