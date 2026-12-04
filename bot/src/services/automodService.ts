import {
  AutoModerationActionOptions,
  AutoModerationActionType,
  AutoModerationRuleEventType,
  AutoModerationRuleKeywordPresetType,
  AutoModerationRuleTriggerType,
  Guild,
} from 'discord.js';
import { ConfigManager, isValidSnowflake } from '../config/configManager';
import { LocaleManager } from '../config/locale';
import { PermissionService } from './permissionService';

const PRESET_MAP: Record<'Profanity' | 'Slurs' | 'SexualContent', AutoModerationRuleKeywordPresetType> = {
  Profanity: AutoModerationRuleKeywordPresetType.Profanity,
  Slurs: AutoModerationRuleKeywordPresetType.Slurs,
  SexualContent: AutoModerationRuleKeywordPresetType.SexualContent,
};

/**
 * Keeps Discord's native KeywordPreset AutoMod rule (Profanity / Slurs / SexualContent)
 * synchronized with config.yml, automatically exempting staff roles and DiscordSRV channels.
 */
export class AutoModService {
  constructor(
    private readonly configManager: ConfigManager,
    private readonly locale: LocaleManager,
    private readonly permissionService: PermissionService
  ) {}

  async syncNativeAutoModRule(guild: Guild): Promise<string> {
    const cfg = this.configManager.config;
    const amCfg = cfg.antispam.discordAutoMod;

    try {
      const existingRules = await guild.autoModerationRules.fetch();
      const existingPresetRule = existingRules.find(
        (r) =>
          r.triggerType === AutoModerationRuleTriggerType.KeywordPreset &&
          (r.name === amCfg.ruleName || r.creatorId === guild.client.user.id)
      );

      if (!amCfg.enabled || amCfg.presets.length === 0) {
        if (existingPresetRule && existingPresetRule.enabled) {
          await existingPresetRule.setEnabled(false, 'Вимкнено в config.yml');
          return 'Discord AutoMod вимкнено.';
        }
        return 'Discord AutoMod вимкнено.';
      }

      const presets = amCfg.presets.map((p) => PRESET_MAP[p]);

      const exemptRoleSet = new Set<string>();
      for (const id of [
        ...this.permissionService.getAllStaffRoleIds(),
        ...cfg.antispam.exemptRoles,
        ...amCfg.exemptRoles,
      ]) {
        if (isValidSnowflake(id) && guild.roles.cache.has(id)) {
          exemptRoleSet.add(id);
        }
      }
      // Discord allows up to 20 exempt roles
      const exemptRoles = Array.from(exemptRoleSet).slice(0, 20);

      const exemptChannelSet = new Set<string>();
      for (const id of [
        ...cfg.discordSrvChannels,
        ...cfg.antispam.exemptChannels,
        ...amCfg.exemptChannels,
      ]) {
        if (isValidSnowflake(id) && guild.channels.cache.has(id)) {
          exemptChannelSet.add(id);
        }
      }
      // Discord allows up to 50 exempt channels
      const exemptChannels = Array.from(exemptChannelSet).slice(0, 50);

      const actions: AutoModerationActionOptions[] = [
        {
          type: AutoModerationActionType.BlockMessage,
          metadata: {
            customMessage: this.locale.t('moderation.autoModCustomMessage').slice(0, 150),
          },
        },
      ];

      if (
        isValidSnowflake(cfg.logs.moderationChannelId) &&
        guild.channels.cache.has(cfg.logs.moderationChannelId)
      ) {
        actions.push({
          type: AutoModerationActionType.SendAlertMessage,
          metadata: {
            channel: cfg.logs.moderationChannelId,
          },
        });
      }

      if (existingPresetRule) {
        await existingPresetRule.edit({
          name: amCfg.ruleName,
          enabled: true,
          triggerMetadata: {
            presets,
            allowList: amCfg.allowList.slice(0, 100),
          },
          actions,
          exemptRoles,
          exemptChannels,
          reason: 'Синхронізація Discord AutoMod із config.yml',
        });
        return 'Discord AutoMod оновлено.';
      } else {
        await guild.autoModerationRules.create({
          name: amCfg.ruleName,
          enabled: true,
          eventType: AutoModerationRuleEventType.MessageSend,
          triggerType: AutoModerationRuleTriggerType.KeywordPreset,
          triggerMetadata: {
            presets,
            allowList: amCfg.allowList.slice(0, 100),
          },
          actions,
          exemptRoles,
          exemptChannels,
          reason: 'Створення правила Discord AutoMod із config.yml',
        });
        return 'Discord AutoMod створено.';
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[AutoModService] Could not sync native Discord AutoMod rule:', msg);
      return `Discord AutoMod не синхронізовано (перевірте право ManageGuild): ${msg}`;
    }
  }
}
