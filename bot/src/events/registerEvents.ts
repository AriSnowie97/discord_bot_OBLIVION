import {
  Collection,
  Events,
  GuildMember,
  Message,
  MessageFlags,
  PartialGuildMember,
  PartialMessage,
} from 'discord.js';
import { BotCommand, BotContext } from '../commands/types';

export function registerBotEvents(
  ctx: BotContext,
  commands: Collection<string, BotCommand>
): void {
  const { client } = ctx;

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (interaction.isAutocomplete()) {
        const command = commands.get(interaction.commandName);
        if (command?.autocomplete) {
          await command.autocomplete(interaction, ctx);
        }
        return;
      }

      if (interaction.isButton()) {
        if (interaction.customId.startsWith('ticket:')) {
          await ctx.ticketService.handleButton(interaction);
        }
        return;
      }

      if (!interaction.isChatInputCommand()) return;

      const command = commands.get(interaction.commandName);
      if (!command) return;

      if (!interaction.inGuild() || !interaction.member) {
        await interaction.reply({
          content: ctx.locale.t('common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const member = interaction.member as GuildMember;
      if (!ctx.permissionService.hasAccess(member, command.access)) {
        const key =
          command.access === 'admin'
            ? 'common.adminOnly'
            : command.access === 'staff'
              ? 'common.staffOnly'
              : 'common.noPermission';
        await interaction.reply({
          content: ctx.locale.t(key),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await command.execute(interaction, ctx);
    } catch (err) {
      await ctx.logService.logError(
        `Interaction (${interaction.isChatInputCommand() ? `/${interaction.commandName}` : interaction.type})`,
        err
      );

      if (interaction.isRepliable()) {
        const content = ctx.locale.t('common.internalError');
        if (interaction.deferred || interaction.replied) {
          await interaction.editReply({ content }).catch(() => {});
        } else {
          await interaction
            .reply({ content, flags: MessageFlags.Ephemeral })
            .catch(() => {});
        }
      }
    }
  });

  client.on(Events.MessageCreate, (message: Message) => {
    void ctx.antiSpamService.handleMessage(message, false).catch((err) => {
      void ctx.logService.logError('MessageCreate antispam', err);
    });
  });

  client.on(Events.MessageUpdate, (oldMsg: Message | PartialMessage, newMsg: Message | PartialMessage) => {
    void (async () => {
      try {
        const fullNew = newMsg.partial ? await newMsg.fetch() : newMsg;
        if (!oldMsg.partial && oldMsg.content === fullNew.content) return;
        await ctx.antiSpamService.handleMessage(fullNew, true);
      } catch (err) {
        // Ignore deleted/inaccessible messages
        if (!(err instanceof Error && err.message.includes('Unknown Message'))) {
          await ctx.logService.logError('MessageUpdate antispam', err);
        }
      }
    })();
  });

  client.on(
    Events.GuildMemberUpdate,
    (oldMember: GuildMember | PartialGuildMember, newMember: GuildMember) => {
      void (async () => {
        try {
          await ctx.syncService.handleGuildMemberUpdate(
            oldMember.partial ? null : oldMember,
            newMember
          );
        } catch (err) {
          await ctx.logService.logError(`GuildMemberUpdate (${newMember.id})`, err);
        }
      })();
    }
  );

  client.on(Events.GuildMemberAdd, (member: GuildMember) => {
    if (member.user.bot || member.guild.id !== ctx.env.discordGuildId) return;
    void (async () => {
      try {
        const linked = await ctx.linkRepo.findByDiscordId(member.id);
        if (linked) {
          await ctx.syncService.syncMember(
            member.id,
            `Повернення прив'язаного гравця (${linked.mcName}) на сервер`,
            { logChanges: true }
          );
        }
      } catch (err) {
        await ctx.logService.logError(`GuildMemberAdd (${member.id})`, err);
      }
    })();
  });

  client.on(Events.InviteCreate, (invite) => {
    if (invite.guild?.id === ctx.env.discordGuildId) {
      ctx.antiSpamService.addOwnInviteCode(invite.code);
    }
  });

  client.on(Events.InviteDelete, (invite) => {
    if (invite.guild?.id === ctx.env.discordGuildId) {
      ctx.antiSpamService.removeOwnInviteCode(invite.code);
    }
  });

  client.on(Events.Error, (err) => {
    void ctx.logService.logError('Discord Client Error', err);
  });

  client.on(Events.ShardReconnecting, (shardId) => {
    console.warn(`[Discord] Shard #${shardId} reconnecting...`);
  });

  client.on(Events.ShardResume, (shardId) => {
    console.log(`[Discord] Shard #${shardId} resumed. Running catch-up sync...`);
    void ctx.syncService.drainUnprocessedEvents();
    void ctx.syncService.updateBotPresence();
  });
}
