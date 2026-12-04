import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChannelType,
  ColorResolvable,
  EmbedBuilder,
  GuildMember,
  MessageFlags,
  OverwriteResolvable,
  PermissionFlagsBits,
  TextChannel,
} from 'discord.js';
import { ConfigManager, isValidSnowflake } from '../config/configManager';
import { LocaleManager } from '../config/locale';
import { LinkRepository } from '../database/repositories/linkRepo';
import { TicketRepository } from '../database/repositories/ticketRepo';
import { slugifyChannelPart } from '../utils/ukrainian';
import { LogService } from './logService';
import { PermissionService } from './permissionService';

export const TICKET_BTN_CREATE = 'ticket:create';
export const TICKET_BTN_CLOSE_REQUEST = 'ticket:close_request';
export const TICKET_BTN_CLOSE_CONFIRM = 'ticket:close_confirm';
export const TICKET_BTN_CLOSE_CANCEL = 'ticket:close_cancel';

export class TicketService {
  // In-memory lock per user to prevent double-click race creating 2 channels simultaneously
  private readonly creatingUsers = new Set<string>();

  constructor(
    private readonly configManager: ConfigManager,
    private readonly locale: LocaleManager,
    private readonly ticketRepo: TicketRepository,
    private readonly linkRepo: LinkRepository,
    private readonly permissionService: PermissionService,
    private readonly logService: LogService
  ) {}

  buildPanelMessage(): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
    const color = (this.configManager.config.tickets.embedColor || '#5865F2') as ColorResolvable;
    const embed = new EmbedBuilder()
      .setTitle(this.locale.t('tickets.panelTitle'))
      .setDescription(this.locale.t('tickets.panelDescription'))
      .setColor(color);

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(TICKET_BTN_CREATE)
        .setLabel(this.locale.t('tickets.panelButton'))
        .setEmoji('📩')
        .setStyle(ButtonStyle.Primary)
    );

    return { embeds: [embed], components: [row] };
  }

  async handleButton(interaction: ButtonInteraction): Promise<void> {
    switch (interaction.customId) {
      case TICKET_BTN_CREATE:
        await this.handleCreateTicket(interaction);
        break;
      case TICKET_BTN_CLOSE_REQUEST:
        await this.handleCloseRequest(interaction);
        break;
      case TICKET_BTN_CLOSE_CONFIRM:
        await this.handleCloseConfirm(interaction);
        break;
      case TICKET_BTN_CLOSE_CANCEL:
        await this.handleCloseCancel(interaction);
        break;
    }
  }

  private async handleCreateTicket(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.member) {
      await interaction.reply({
        content: this.locale.t('common.guildOnly'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const userId = interaction.user.id;
    if (this.creatingUsers.has(userId)) {
      await interaction.reply({
        content: this.locale.t('tickets.alreadyClosing'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    this.creatingUsers.add(userId);

    try {
      const cfg = this.configManager.config.tickets;
      if (!isValidSnowflake(cfg.categoryId)) {
        await interaction.editReply({ content: this.locale.t('tickets.categoryNotConfigured') });
        return;
      }

      // Check existing open tickets for this author (auto-healing stale records if channel was deleted)
      const openTickets = await this.ticketRepo.findOpenByAuthor(interaction.guild.id, userId);
      const liveOpenTickets = [];
      for (const ticket of openTickets) {
        const ch = await interaction.guild.channels.fetch(ticket.channelId).catch(() => null);
        if (ch) {
          liveOpenTickets.push(ticket);
        } else {
          await this.ticketRepo.markClosed(ticket.channelId);
        }
      }

      if (liveOpenTickets.length >= cfg.maxOpenPerUser) {
        await interaction.editReply({
          content: this.locale.t('tickets.alreadyOpen', {
            channelId: liveOpenTickets[0].channelId,
            max: cfg.maxOpenPerUser,
          }),
        });
        return;
      }

      const linked = await this.linkRepo.findByDiscordId(userId);
      const ticketNumber = await this.ticketRepo.allocateNextNumber();
      const paddedNumber = String(ticketNumber).padStart(4, '0');

      const member = interaction.member as GuildMember;
      const baseNick = linked?.mcName || member.displayName || interaction.user.username;
      const slugNick = slugifyChannelPart(baseNick, 24);
      const channelName = `${cfg.channelPrefix}-${paddedNumber}-${slugNick}`;

      const staffRoleIds = this.permissionService.getAllStaffRoleIds();
      const permissionOverwrites: OverwriteResolvable[] = [
        {
          id: interaction.guild.id, // @everyone
          deny: [PermissionFlagsBits.ViewChannel],
        },
        {
          id: userId,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.EmbedLinks,
          ],
        },
        {
          id: interaction.client.user.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.ManageChannels,
            PermissionFlagsBits.ManageMessages,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.EmbedLinks,
          ],
        },
      ];

      for (const roleId of staffRoleIds) {
        if (!interaction.guild.roles.cache.has(roleId)) continue;
        permissionOverwrites.push({
          id: roleId,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.EmbedLinks,
            PermissionFlagsBits.ManageMessages,
          ],
        });
      }

      const ticketChannel = await interaction.guild.channels.create({
        name: channelName,
        type: ChannelType.GuildText,
        parent: cfg.categoryId,
        topic: `Тікет #${paddedNumber} | Автор: ${interaction.user.tag} (${userId})${
          linked ? ` | MC: ${linked.mcName} (${linked.mcUuid})` : ''
        }`,
        permissionOverwrites,
        reason: `Створення тікету #${paddedNumber} користувачем ${interaction.user.tag}`,
      });

      await this.ticketRepo.create({
        ticketNumber,
        guildId: interaction.guild.id,
        channelId: ticketChannel.id,
        authorDiscordId: userId,
        authorMcUuid: linked?.mcUuid ?? null,
        authorMcName: linked?.mcName ?? null,
      });

      const welcomeEmbed = new EmbedBuilder()
        .setTitle(this.locale.t('tickets.welcomeTitle', { number: paddedNumber }))
        .setDescription(this.locale.t('tickets.welcomeDesc', { authorId: userId }))
        .setColor((cfg.embedColor || '#5865F2') as ColorResolvable)
        .addFields({
          name: this.locale.t('tickets.fieldAuthor'),
          value: `<@${userId}> (\`${interaction.user.tag}\`)`,
          inline: true,
        })
        .setTimestamp();

      if (linked) {
        welcomeEmbed.addFields(
          {
            name: this.locale.t('tickets.fieldMcNick'),
            value: `\`${linked.mcName}\``,
            inline: true,
          },
          {
            name: this.locale.t('tickets.fieldMcUuid'),
            value: `\`${linked.mcUuid}\``,
            inline: false,
          }
        );
      } else {
        welcomeEmbed.addFields({
          name: 'Minecraft',
          value: this.locale.t('tickets.fieldMcNotLinked'),
          inline: true,
        });
      }

      const closeRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(TICKET_BTN_CLOSE_REQUEST)
          .setLabel(this.locale.t('tickets.closeButton'))
          .setEmoji('🔒')
          .setStyle(ButtonStyle.Danger)
      );

      const mentions = [`<@${userId}>`];
      if (cfg.pingStaffOnCreate && staffRoleIds.length > 0) {
        mentions.push(...staffRoleIds.map((id) => `<@&${id}>`));
      }

      await ticketChannel.send({
        content: mentions.join(' '),
        embeds: [welcomeEmbed],
        components: [closeRow],
      });

      await this.logService.send('tickets', {
        title: this.locale.t('logs.ticketOpenedTitle', { number: paddedNumber }),
        color: 0x57f287,
        fields: [
          { name: 'Номер', value: `#${paddedNumber}`, inline: true },
          { name: 'Відкрив', value: `<@${userId}>`, inline: true },
          { name: 'Канал', value: `<#${ticketChannel.id}>`, inline: true },
          ...(linked
            ? [{ name: 'Minecraft', value: `\`${linked.mcName}\` (\`${linked.mcUuid}\`)`, inline: false }]
            : []),
        ],
      });

      await interaction.editReply({
        content: this.locale.t('tickets.createdReply', { channelId: ticketChannel.id }),
      });
    } finally {
      this.creatingUsers.delete(userId);
    }
  }

  private async handleCloseRequest(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.member || !interaction.channelId) return;

    const ticket = await this.ticketRepo.findByChannelId(interaction.channelId);
    if (!ticket || ticket.status !== 'OPEN') {
      await interaction.reply({
        content: this.locale.t('tickets.alreadyClosing'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const member = interaction.member as GuildMember;
    const isAllowed =
      ticket.authorDiscordId === interaction.user.id || this.permissionService.isStaff(member);
    if (!isAllowed) {
      await interaction.reply({
        content: this.locale.t('tickets.closeNoPermission'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const confirmRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(TICKET_BTN_CLOSE_CONFIRM)
        .setLabel(this.locale.t('tickets.closeConfirmButton'))
        .setEmoji('✅')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(TICKET_BTN_CLOSE_CANCEL)
        .setLabel(this.locale.t('tickets.closeCancelButton'))
        .setEmoji('❌')
        .setStyle(ButtonStyle.Secondary)
    );

    await interaction.reply({
      content: this.locale.t('tickets.closeConfirmPrompt'),
      components: [confirmRow],
      flags: MessageFlags.Ephemeral,
    });
  }

  private async handleCloseConfirm(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.member || !interaction.channel) return;

    const existing = await this.ticketRepo.findByChannelId(interaction.channelId);
    if (!existing) {
      await interaction.update({
        content: this.locale.t('tickets.notATicketChannel'),
        components: [],
      });
      return;
    }

    const member = interaction.member as GuildMember;
    const isAllowed =
      existing.authorDiscordId === interaction.user.id || this.permissionService.isStaff(member);
    if (!isAllowed) {
      await interaction.update({
        content: this.locale.t('tickets.closeNoPermission'),
        components: [],
      });
      return;
    }

    // Atomically transition OPEN -> CLOSING to avoid duplicate close execution
    const closing = await this.ticketRepo.markClosing(interaction.channelId, interaction.user.id);
    if (!closing) {
      await interaction.update({
        content: this.locale.t('tickets.alreadyClosing'),
        components: [],
      });
      return;
    }

    const delaySeconds = this.configManager.config.tickets.deleteDelaySeconds;
    const paddedNumber = String(closing.ticketNumber).padStart(4, '0');
    const closedUnix = Math.floor(Date.now() / 1000);

    await interaction.update({
      content: this.locale.t('tickets.closingNotice', {
        userId: interaction.user.id,
        seconds: delaySeconds,
      }),
      components: [],
    });

    if (interaction.channel.isTextBased() && 'send' in interaction.channel) {
      await (interaction.channel as TextChannel)
        .send({
          content: this.locale.t('tickets.closingNotice', {
            userId: interaction.user.id,
            seconds: delaySeconds,
          }),
        })
        .catch(() => {});
    }

    await this.logService.send('tickets', {
      title: this.locale.t('logs.ticketClosedTitle', { number: paddedNumber }),
      color: 0xed4245,
      fields: [
        { name: 'Номер', value: `#${paddedNumber}`, inline: true },
        { name: 'Відкрив', value: `<@${closing.authorDiscordId}>`, inline: true },
        { name: 'Закрив', value: `<@${interaction.user.id}>`, inline: true },
        { name: 'Час закриття', value: `<t:${closedUnix}:f>`, inline: false },
      ],
    });

    const channelToDelete = interaction.channel;
    setTimeout(() => {
      void (async () => {
        try {
          await this.ticketRepo.markClosed(closing.channelId, interaction.user.id);
          if (!channelToDelete.isDMBased()) {
            await channelToDelete.delete(
              `Тікет #${paddedNumber} закрито користувачем ${interaction.user.tag}`
            );
          }
        } catch (err) {
          console.warn(`[TicketService] Failed to delete ticket channel #${paddedNumber}:`, err);
        }
      })();
    }, delaySeconds * 1000);
  }

  private async handleCloseCancel(interaction: ButtonInteraction): Promise<void> {
    await interaction.update({
      content: this.locale.t('tickets.closeCancelled'),
      components: [],
    });
  }
}
