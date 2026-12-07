import { ActivityType, Client, EmbedBuilder, Guild, GuildMember } from 'discord.js';
import { BotEnv } from '../config/env';
import { ConfigManager } from '../config/configManager';
import { LocaleManager } from '../config/locale';
import { FullPlayerSyncSnapshot, LinkRepository } from '../database/repositories/linkRepo';
import { SyncEventRepository, SyncEventRow } from '../database/repositories/syncEventRepo';
import { pluralUk } from '../utils/ukrainian';
import { LogService } from './logService';
import { RoleSyncQueue } from './roleQueue';
import { computeDesiredMemberState, computeTargetRoles } from './syncLogic';

export interface MemberSyncResult {
  discordId: string;
  foundInGuild: boolean;
  linked: boolean;
  mcName: string | null;
  added: string[];
  removed: string[];
  nickChanged: boolean;
  changed: boolean;
}

export class SyncService {
  private readonly queue = new RoleSyncQueue({ concurrency: 2, minDelayMs: 250, maxRetries: 3 });
  private presenceTimer: NodeJS.Timeout | null = null;
  private draining = false;
  private drainRequestedAgain = false;
  private pluginOfflineWarned = false;

  constructor(
    private readonly client: Client,
    private readonly env: BotEnv,
    private readonly configManager: ConfigManager,
    private readonly locale: LocaleManager,
    private readonly linkRepo: LinkRepository,
    private readonly syncEventRepo: SyncEventRepository,
    private readonly logService: LogService
  ) {}

  private async getGuild(): Promise<Guild | null> {
    try {
      return await this.client.guilds.fetch(this.env.discordGuildId);
    } catch (err) {
      console.error('[SyncService] Failed to fetch target guild:', err);
      return null;
    }
  }

  async syncMember(
    discordId: string,
    reason: string,
    options?: { logChanges?: boolean; logTitleKey?: string }
  ): Promise<MemberSyncResult> {
    return this.queue.enqueue(discordId, () => this.performMemberSync(discordId, reason, options));
  }

  private async performMemberSync(
    discordId: string,
    reason: string,
    options?: { logChanges?: boolean; logTitleKey?: string }
  ): Promise<MemberSyncResult> {
    const guild = await this.getGuild();
    if (!guild) {
      return {
        discordId,
        foundInGuild: false,
        linked: false,
        mcName: null,
        added: [],
        removed: [],
        nickChanged: false,
        changed: false,
      };
    }

    const snapshot = await this.linkRepo.getFullSnapshotByDiscordId(discordId);
    let member: GuildMember;
    try {
      member = await guild.members.fetch(discordId);
    } catch {
      return {
        discordId,
        foundInGuild: false,
        linked: snapshot !== null,
        mcName: snapshot?.mcName ?? null,
        added: [],
        removed: [],
        nickChanged: false,
        changed: false,
      };
    }

    return this.applySnapshotToMember(guild, member, snapshot, reason, options);
  }

  private async applySnapshotToMember(
    guild: Guild,
    member: GuildMember,
    snapshot: FullPlayerSyncSnapshot | null,
    reason: string,
    options?: { logChanges?: boolean; logTitleKey?: string }
  ): Promise<MemberSyncResult> {
    const cfg = this.configManager.config;
    const managedRoleIds = this.configManager.getManagedRoleIds();
    const desired = computeDesiredMemberState(snapshot, cfg);

    // Filter out roles that don't exist in guild or are above bot's highest role
    const botMember = guild.members.me ?? (await guild.members.fetchMe());
    const botHighestPos = botMember.roles.highest.position;

    const editableManagedRoles = new Set<string>();
    const uneditableRoles: string[] = [];

    for (const roleId of managedRoleIds) {
      const role = guild.roles.cache.get(roleId);
      if (!role) continue;
      if (role.managed || role.position >= botHighestPos) {
        if (desired.desiredManagedRoles.has(roleId) || member.roles.cache.has(roleId)) {
          uneditableRoles.push(roleId);
        }
        continue;
      }
      editableManagedRoles.add(roleId);
    }

    if (uneditableRoles.length > 0) {
      console.warn(
        `[SyncService] Bot role is not high enough to manage roles: ${uneditableRoles.join(', ')}`
      );
    }

    const filteredDesired = new Set<string>();
    for (const roleId of desired.desiredManagedRoles) {
      if (editableManagedRoles.has(roleId)) {
        filteredDesired.add(roleId);
      }
    }

    const roleDiff = computeTargetRoles(
      member.roles.cache.keys(),
      editableManagedRoles,
      filteredDesired,
      guild.id
    );

    // Determine if nickname needs changing (skip server owner & unmanageable members cleanly!)
    let shouldChangeNick = false;
    let targetNick: string | null = null;
    if (desired.desiredNick !== undefined) {
      const canEditNick = member.id !== guild.ownerId && member.manageable;
      const currentNick = member.nickname ?? null;
      if (canEditNick && currentNick !== desired.desiredNick) {
        shouldChangeNick = true;
        targetNick = desired.desiredNick;
      }
    }

    let nickChanged = false;
    let rolesApplied = false;

    if (roleDiff.changed && shouldChangeNick) {
      // Single PATCH request for both roles and nickname!
      try {
        await member.edit({
          roles: roleDiff.targetRoleIds,
          nick: targetNick,
          reason,
        });
        rolesApplied = true;
        nickChanged = true;
      } catch (err) {
        // Fallback: apply roles separately so a nickname restriction never blocks role sync
        console.warn(`[SyncService] Combined edit failed for ${member.id}, retrying roles-only:`, err);
        await member.roles.set(roleDiff.targetRoleIds, reason);
        rolesApplied = true;
        try {
          await member.setNickname(targetNick, reason);
          nickChanged = true;
        } catch {
          // Skip nick silently if Discord forbids it
        }
      }
    } else if (roleDiff.changed) {
      await member.roles.set(roleDiff.targetRoleIds, reason);
      rolesApplied = true;
    } else if (shouldChangeNick) {
      try {
        await member.setNickname(targetNick, reason);
        nickChanged = true;
      } catch (err) {
        console.warn(`[SyncService] Failed to update nickname for ${member.id}:`, err);
      }
    }

    const changed = rolesApplied || nickChanged;

    if (changed && options?.logChanges !== false) {
      const fields: Array<{ name: string; value: string; inline?: boolean }> = [
        { name: 'Користувач', value: `<@${member.id}>`, inline: true },
        { name: 'Minecraft', value: snapshot ? `\`${snapshot.mcName}\`` : 'Не прив\'язано', inline: true },
        { name: 'Причина', value: reason, inline: false },
      ];
      if (roleDiff.added.length > 0) {
        fields.push({
          name: 'Додано ролі',
          value: roleDiff.added.map((id) => `<@&${id}>`).join(', '),
          inline: false,
        });
      }
      if (roleDiff.removed.length > 0) {
        fields.push({
          name: 'Знято ролі',
          value: roleDiff.removed.map((id) => `<@&${id}>`).join(', '),
          inline: false,
        });
      }
      if (nickChanged) {
        fields.push({
          name: 'Нікнейм',
          value: targetNick ? `\`${targetNick}\`` : 'Скинуто',
          inline: true,
        });
      }

      await this.logService.send('sync', {
        title: this.locale.t(options?.logTitleKey ?? 'logs.rolesSyncedTitle'),
        color: options?.logTitleKey === 'logs.manualRollbackTitle' ? 0xfaa61a : 0x57f287,
        fields,
      });
    }

    return {
      discordId: member.id,
      foundInGuild: true,
      linked: snapshot !== null,
      mcName: snapshot?.mcName ?? null,
      added: rolesApplied ? roleDiff.added : [],
      removed: rolesApplied ? roleDiff.removed : [],
      nickChanged,
      changed,
    };
  }

  /**
   * Drains all unprocessed sync_events from PostgreSQL in order.
   */
  async drainUnprocessedEvents(): Promise<void> {
    if (this.draining) {
      this.drainRequestedAgain = true;
      return;
    }

    this.draining = true;
    try {
      while (true) {
        const events = await this.syncEventRepo.fetchUnprocessedEvents(200);
        if (events.length === 0) break;

        let presenceDirty = false;
        let fullStatusReconcile = false;

        for (const event of events) {
          try {
            const flags = await this.processSingleEvent(event);
            if (flags.presenceDirty) presenceDirty = true;
            if (flags.fullStatusReconcile) fullStatusReconcile = true;
            await this.syncEventRepo.markEventProcessed(event.id);
          } catch (err) {
            console.error(`[SyncService] Failed to process sync_event #${event.id}:`, err);
            await this.logService.logError(`sync_event #${event.id} (${event.eventType})`, err);
            // Mark processed so a permanently malformed event doesn't poison the queue
            await this.syncEventRepo.markEventProcessed(event.id);
          }
        }

        if (presenceDirty) {
          this.schedulePresenceUpdate();
        }
        if (fullStatusReconcile) {
          void this.fullResync({ triggerPluginRefresh: false });
        }
      }
    } finally {
      this.draining = false;
      if (this.drainRequestedAgain) {
        this.drainRequestedAgain = false;
        void this.drainUnprocessedEvents();
      }
    }
  }

  private async processSingleEvent(
    event: SyncEventRow
  ): Promise<{ presenceDirty: boolean; fullStatusReconcile: boolean }> {
    let presenceDirty = false;
    let fullStatusReconcile = false;

    let discordId = event.discordId;
    if (!discordId && event.mcUuid) {
      const linked = await this.linkRepo.findByMcUuid(event.mcUuid);
      discordId = linked?.discordId ?? null;
    }

    switch (event.eventType) {
      case 'LINK_COMPLETED': {
        presenceDirty = true;
        if (discordId) {
          const mcName = String(event.payload.mcName ?? '');
          const mcUuid = event.mcUuid ?? String(event.payload.mcUuid ?? '');
          await this.syncMember(discordId, `Прив'язка акаунту (${mcName})`, { logChanges: true });

          await this.logService.send('sync', {
            title: this.locale.t('logs.linkCreatedTitle'),
            color: 0x57f287,
            fields: [
              { name: 'Discord', value: `<@${discordId}>`, inline: true },
              { name: 'Minecraft', value: `\`${mcName}\``, inline: true },
              { name: 'UUID', value: `\`${mcUuid}\``, inline: false },
            ],
          });

          // Send DM confirmation to player (gracefully ignore closed DMs)
          await this.trySendDm(
            discordId,
            new EmbedBuilder()
              .setTitle(this.locale.t('link.dmSuccessTitle'))
              .setDescription(
                this.locale.t('link.dmSuccessDesc', { mcNick: mcName, mcUuid })
              )
              .setColor(0x57f287)
              .setTimestamp()
          );
        }
        break;
      }

      case 'UNLINK_FROM_MC': {
        if (discordId) {
          const mcName = String(event.payload.mcName ?? '');
          await this.syncMember(discordId, `Відв'язка з гри (${mcName})`, { logChanges: true });

          await this.logService.send('sync', {
            title: this.locale.t('logs.linkRemovedTitle'),
            color: 0xed4245,
            fields: [
              { name: 'Discord', value: `<@${discordId}>`, inline: true },
              { name: 'Minecraft', value: `\`${mcName}\``, inline: true },
              { name: 'Джерело', value: 'Гра (/unlink)', inline: true },
            ],
          });

          await this.trySendDm(
            discordId,
            this.locale.t('link.dmUnlinked', { mcNick: mcName })
          );
        }
        break;
      }

      case 'PLAYER_JOIN':
      case 'PLAYER_SWITCH':
      case 'PLAYER_QUIT': {
        presenceDirty = true;
        if (discordId) {
          const serverName = String(event.payload.server ?? '');
          const reason =
            event.eventType === 'PLAYER_QUIT'
              ? 'Вихід із мережі OBLIVION'
              : `Статус у грі (${serverName || 'OBLIVION'})`;
          // Status role toggles happen frequently — don't spam sync log for every server switch
          await this.syncMember(discordId, reason, { logChanges: false });
        }
        break;
      }

      case 'GROUPS_CHANGED': {
        if (discordId) {
          await this.syncMember(discordId, 'Зміна групи в LuckPerms', { logChanges: true });
        }
        break;
      }

      case 'PROXY_STARTED':
      case 'PROXY_STOPPED':
      case 'ONLINE_SNAPSHOT': {
        presenceDirty = true;
        fullStatusReconcile = true;
        break;
      }

      default:
        console.warn(`[SyncService] Unknown sync event type: ${event.eventType}`);
    }

    return { presenceDirty, fullStatusReconcile };
  }

  /**
   * Full reconciliation of all linked accounts + cleanup of stray managed roles on unlinked members.
   */
  async fullResync(options?: {
    triggerPluginRefresh?: boolean;
  }): Promise<{ total: number; updated: number; errors: number }> {
    if (options?.triggerPluginRefresh) {
      try {
        await this.syncEventRepo.enqueueBotRequest('REQUEST_FULL_REFRESH', {});
      } catch (err) {
        console.warn('[SyncService] Failed to notify plugin for full refresh:', err);
      }
    }

    const guild = await this.getGuild();
    if (!guild) {
      return { total: 0, updated: 0, errors: 1 };
    }

    const snapshots = await this.linkRepo.getAllFullSnapshots();
    const linkedDiscordIds = new Set(snapshots.map((s) => s.discordId));
    const managedRoleIds = this.configManager.getManagedRoleIds();

    // Only audit unlinked guild members for stray managed roles when explicitly enabled
    // (disabled by default during initial rollout so existing unlinked server members keep their roles)
    const membersToCheck = new Set<string>(linkedDiscordIds);
    if (this.configManager.config.roleSync.stripUnlinkedOnResync) {
      try {
        const allMembers = await guild.members.fetch();
        for (const [memberId, member] of allMembers) {
          if (member.user.bot || linkedDiscordIds.has(memberId)) continue;
          for (const roleId of managedRoleIds) {
            if (member.roles.cache.has(roleId)) {
              membersToCheck.add(memberId);
              break;
            }
          }
        }
      } catch (err) {
        console.warn('[SyncService] Could not fetch full guild member list for stray role audit:', err);
      }
    }

    let updated = 0;
    let errors = 0;

    for (const discordId of membersToCheck) {
      try {
        const res = await this.syncMember(discordId, 'Планова пересинхронізація', {
          logChanges: true,
        });
        if (res.changed) updated++;
      } catch (err) {
        errors++;
        console.error(`[SyncService] Error syncing member ${discordId}:`, err);
      }
    }

    await this.updateBotPresence();

    return { total: membersToCheck.size, updated, errors };
  }

  /**
   * Handles GuildMemberUpdate to roll back manual changes to synced roles
   * and (if enabled) manual nickname edits.
   */
  async handleGuildMemberUpdate(
    oldMember: GuildMember | null,
    newMember: GuildMember
  ): Promise<void> {
    if (newMember.user.bot || newMember.guild.id !== this.env.discordGuildId) return;

    const cfg = this.configManager.config;
    const managedRoleIds = this.configManager.getManagedRoleIds();

    let managedRoleChanged = false;
    if (cfg.roleSync.enabled && cfg.roleSync.rollbackManualChanges) {
      if (!oldMember) {
        managedRoleChanged = true;
      } else {
        for (const roleId of managedRoleIds) {
          const hadBefore = oldMember.roles.cache.has(roleId);
          const hasNow = newMember.roles.cache.has(roleId);
          if (hadBefore !== hasNow) {
            managedRoleChanged = true;
            break;
          }
        }
      }
    }

    const nickChangedManually =
      cfg.nickSync.enabled &&
      cfg.nickSync.preventManualChange &&
      (!oldMember || oldMember.nickname !== newMember.nickname) &&
      newMember.id !== newMember.guild.ownerId &&
      newMember.manageable;

    if (!managedRoleChanged && !nickChangedManually) {
      return;
    }

    const snapshot = await this.linkRepo.getFullSnapshotByDiscordId(newMember.id);
    const desired = computeDesiredMemberState(snapshot, cfg);

    // Verify if current state ACTUALLY differs from desired state (prevents feedback loops!)
    let roleMismatch = false;
    if (managedRoleChanged) {
      const botMember = newMember.guild.members.me;
      const botHighestPos = botMember?.roles.highest.position ?? 0;

      for (const roleId of managedRoleIds) {
        const role = newMember.guild.roles.cache.get(roleId);
        if (!role || role.managed || role.position >= botHighestPos) continue;
        const hasNow = newMember.roles.cache.has(roleId);
        const shouldHave = desired.desiredManagedRoles.has(roleId);
        if (hasNow !== shouldHave) {
          roleMismatch = true;
          break;
        }
      }
    }

    let nickMismatch = false;
    if (nickChangedManually && snapshot && desired.desiredNick !== undefined) {
      if ((newMember.nickname ?? null) !== desired.desiredNick) {
        nickMismatch = true;
      }
    }

    if (!roleMismatch && !nickMismatch) {
      return;
    }

    await this.syncMember(
      newMember.id,
      roleMismatch ? 'Відкіт ручної зміни синхронізованої ролі' : 'Повернення синхронізованого нікнейму',
      {
        logChanges: true,
        logTitleKey: 'logs.manualRollbackTitle',
      }
    );
  }

  schedulePresenceUpdate(): void {
    if (this.presenceTimer) return;
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = null;
      void this.updateBotPresence();
    }, 3000);
  }

  async updateBotPresence(): Promise<void> {
    const presenceCfg = this.configManager.config.statusRoles.botPresence;
    if (!presenceCfg.enabled || !this.client.user) return;

    try {
      const { total } = await this.linkRepo.getOnlineCountByServer();
      const playersWord = pluralUk(
        total,
        this.locale.t('presence.playersOne'),
        this.locale.t('presence.playersFew'),
        this.locale.t('presence.playersMany')
      );
      const statusText = this.locale.t('presence.playing', { count: total, playersWord });

      if (presenceCfg.activityType === 'Playing') {
        this.client.user.setPresence({
          status: 'online',
          activities: [{ name: statusText, type: ActivityType.Playing }],
        });
      } else {
        this.client.user.setPresence({
          status: 'online',
          activities: [{ name: 'OBLIVION', state: statusText, type: ActivityType.Custom }],
        });
      }
    } catch (err) {
      console.error('[SyncService] Failed to update bot presence:', err);
    }
  }

  async checkPluginHeartbeat(): Promise<void> {
    try {
      const hb = await this.linkRepo.getLatestPluginHeartbeat();
      const staleThresholdMs = 3 * 60 * 1000;
      const isStale = !hb || Date.now() - hb.lastSeen.getTime() > staleThresholdMs;

      if (isStale && !this.pluginOfflineWarned) {
        this.pluginOfflineWarned = true;
        await this.logService.send('sync', {
          title: this.locale.t('logs.pluginWarningTitle'),
          color: 0xfaa61a,
          description: hb
            ? `Плагін **OblivionLink** на Velocity не надсилав сигнал з <t:${Math.floor(hb.lastSeen.getTime() / 1000)}:R>.`
            : 'Плагін **OblivionLink** ще жодного разу не підключався до бази даних.',
        });
      } else if (!isStale && this.pluginOfflineWarned) {
        this.pluginOfflineWarned = false;
        await this.logService.send('sync', {
          title: 'Зв\'язок із плагіном відновлено',
          color: 0x57f287,
          description: `Плагін **OblivionLink** знову активний (онлайн: ${hb.onlineCount}).`,
        });
      }
    } catch (err) {
      console.error('[SyncService] Failed to check plugin heartbeat:', err);
    }
  }

  async trySendDm(discordId: string, content: string | EmbedBuilder): Promise<void> {
    try {
      const user = await this.client.users.fetch(discordId);
      if (typeof content === 'string') {
        await user.send({ content });
      } else {
        await user.send({ embeds: [content] });
      }
    } catch {
      // User may have DMs disabled — fail silently
    }
  }
}
