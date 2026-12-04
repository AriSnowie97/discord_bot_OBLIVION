import {
  ChannelType,
  GuildMember,
  MessageFlags,
  SlashCommandBuilder,
  TextChannel,
} from 'discord.js';
import { BotCommand } from './types';

export const ticketCommand: BotCommand = {
  access: 'staff', // Enforced per-subcommand below (panel = admin, add = staff)
  data: new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Керування системою тікетів')
    .addSubcommand((sub) =>
      sub
        .setName('panel')
        .setDescription('Опублікувати панель із кнопкою створення тікету (лише для адміністраторів)')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Канал для публікації панелі (за замовчуванням — поточний)')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Додати учасника до поточного тікету')
        .addUserOption((opt) =>
          opt.setName('user').setDescription('Учасник, якого потрібно додати').setRequired(true)
        )
    ),

  async execute(interaction, ctx) {
    if (!interaction.guild || !interaction.member) {
      await interaction.reply({
        content: ctx.locale.t('common.guildOnly'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const member = interaction.member as GuildMember;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'panel') {
      if (!ctx.permissionService.isAdmin(member)) {
        await interaction.reply({
          content: ctx.locale.t('common.adminOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const targetChannel = (interaction.options.getChannel('channel') ?? interaction.channel) as TextChannel | null;
      if (!targetChannel || !('send' in targetChannel)) {
        await interaction.editReply({ content: ctx.locale.t('common.internalError') });
        return;
      }

      const panelPayload = ctx.ticketService.buildPanelMessage();
      await targetChannel.send(panelPayload);

      await interaction.editReply({
        content: ctx.locale.t('tickets.panelSent', { channelId: targetChannel.id }),
      });
      return;
    }

    if (subcommand === 'add') {
      if (!ctx.permissionService.isStaff(member)) {
        await interaction.reply({
          content: ctx.locale.t('common.staffOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply();

      const ticket = await ctx.ticketRepo.findByChannelId(interaction.channelId);
      if (!ticket || ticket.status !== 'OPEN') {
        await interaction.editReply({ content: ctx.locale.t('tickets.notATicketChannel') });
        return;
      }

      const targetUser = interaction.options.getUser('user', true);
      const channel = interaction.channel as TextChannel;

      await channel.permissionOverwrites.edit(
        targetUser.id,
        {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
          AttachFiles: true,
          EmbedLinks: true,
        },
        { reason: `Додано до тікету персоналом ${interaction.user.tag}` }
      );

      await interaction.editReply({
        content: ctx.locale.t('tickets.memberAdded', { userId: targetUser.id }),
      });
    }
  },
};
