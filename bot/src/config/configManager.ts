import fs from 'fs';
import YAML from 'yaml';
import { z } from 'zod';

const snowflakeOptional = z.string().trim().default('');
const snowflakeArray = z.array(z.string().trim()).default([]);

const roleGroupSchema = z.object({
  weight: z.number().int().default(0),
  role: z.string().trim().default(''),
  name: z.string().trim().min(1),
});

const serverStatusSchema = z.object({
  roleId: z.string().trim().default(''),
  displayName: z.string().trim().min(1),
});

const filterBaseSchema = z.object({
  enabled: z.boolean().default(true),
  exemptRoles: snowflakeArray,
  exemptChannels: snowflakeArray,
});

export const botConfigSchema = z.object({
  permissions: z
    .object({
      adminRoles: snowflakeArray,
      staffRoles: snowflakeArray,
      adminUsers: snowflakeArray,
    })
    .default({ adminRoles: [], staffRoles: [], adminUsers: [] }),

  logs: z
    .object({
      moderationChannelId: snowflakeOptional,
      ticketsChannelId: snowflakeOptional,
      syncChannelId: snowflakeOptional,
      errorsChannelId: snowflakeOptional,
    })
    .default({
      moderationChannelId: '',
      ticketsChannelId: '',
      syncChannelId: '',
      errorsChannelId: '',
    }),

  discordSrvChannels: snowflakeArray,

  linking: z
    .object({
      codeLength: z.number().int().min(4).max(12).default(6),
      codeTtlMinutes: z.number().int().min(1).max(60).default(5),
      pluginRequestTimeoutSeconds: z.number().int().min(2).max(60).default(10),
      periodicSyncMinutes: z.number().int().min(1).max(120).default(10),
    })
    .default({}),

  roleSync: z
    .object({
      enabled: z.boolean().default(true),
      linkedRole: snowflakeOptional,
      mode: z.enum(['highest', 'all']).default('highest'),
      rollbackManualChanges: z.boolean().default(true),
      stripUnlinkedOnResync: z.boolean().default(false),
      groups: z.record(z.string(), roleGroupSchema).default({}),
    })
    .default({}),

  nickSync: z
    .object({
      enabled: z.boolean().default(true),
      format: z.string().min(1).default('{mc_nick}'),
      preventManualChange: z.boolean().default(true),
      resetOnUnlink: z.boolean().default(false),
    })
    .default({}),

  statusRoles: z
    .object({
      enabled: z.boolean().default(true),
      playingRoleId: snowflakeOptional,
      servers: z.record(z.string(), serverStatusSchema).default({}),
      botPresence: z
        .object({
          enabled: z.boolean().default(true),
          activityType: z.enum(['Custom', 'Playing']).default('Custom'),
        })
        .default({}),
    })
    .default({}),

  tickets: z
    .object({
      categoryId: snowflakeOptional,
      channelPrefix: z.string().trim().min(1).max(20).default('тікет'),
      maxOpenPerUser: z.number().int().min(1).max(10).default(1),
      deleteDelaySeconds: z.number().int().min(1).max(60).default(5),
      extraStaffRoles: snowflakeArray,
      pingStaffOnCreate: z.boolean().default(false),
      embedColor: z.string().trim().default('#5865F2'),
    })
    .default({}),

  purge: z
    .object({
      skipPinned: z.boolean().default(true),
    })
    .default({}),

  antispam: z
    .object({
      enabled: z.boolean().default(true),
      exemptRoles: snowflakeArray,
      exemptChannels: snowflakeArray,
      timeoutStepsMinutes: z.array(z.number().int().min(1).max(40320)).min(1).default([10, 60]),
      escalationWindowMinutes: z.number().int().min(1).max(10080).default(60),
      noticeDeleteSeconds: z.number().int().min(0).max(60).default(8),

      flood: filterBaseSchema
        .extend({
          maxMessages: z.number().int().min(2).max(50).default(5),
          windowSeconds: z.number().int().min(1).max(120).default(5),
        })
        .default({}),

      duplicates: filterBaseSchema
        .extend({
          maxConsecutive: z.number().int().min(2).max(20).default(3),
          windowSeconds: z.number().int().min(5).max(600).default(60),
        })
        .default({}),

      mentions: filterBaseSchema
        .extend({
          maxMentions: z.number().int().min(1).max(50).default(5),
          blockEveryoneHere: z.boolean().default(true),
        })
        .default({}),

      invites: filterBaseSchema.default({}),

      links: filterBaseSchema
        .extend({
          mode: z.enum(['blacklist', 'whitelist']).default('blacklist'),
          phishing: z
            .object({
              enabled: z.boolean().default(true),
              refreshIntervalHours: z.number().int().min(1).max(168).default(24),
              includeSuspiciousList: z.boolean().default(true),
              discordPhishingUrl: z
                .string()
                .url()
                .default(
                  'https://raw.githubusercontent.com/nikolaischunk/discord-phishing-links/main/domain-list.json'
                ),
              discordSuspiciousUrl: z
                .string()
                .url()
                .default(
                  'https://raw.githubusercontent.com/nikolaischunk/discord-phishing-links/main/suspicious-list.json'
                ),
              antiScamDbUrl: z
                .string()
                .url()
                .default(
                  'https://cdn.jsdelivr.net/gh/Andre601/anti-scam-database@main/database/summary.json'
                ),
              antiScamDbFallbackUrl: z
                .string()
                .url()
                .default(
                  'https://raw.githubusercontent.com/Andre601/anti-scam-database/main/database/summary.json'
                ),
            })
            .default({}),
          blacklistedDomains: z.array(z.string().trim().toLowerCase()).default([]),
          whitelistedDomains: z.array(z.string().trim().toLowerCase()).default([]),
        })
        .default({}),

      badWords: filterBaseSchema
        .extend({
          words: z.array(z.string().trim()).default([]),
        })
        .default({}),

      discordAutoMod: z
        .object({
          enabled: z.boolean().default(true),
          ruleName: z.string().trim().min(1).max(100).default('OBLIVION AutoMod — Фільтр контенту'),
          presets: z
            .array(z.enum(['Profanity', 'Slurs', 'SexualContent']))
            .default(['Profanity', 'Slurs', 'SexualContent']),
          allowList: z.array(z.string().trim()).default([]),
          exemptRoles: snowflakeArray,
          exemptChannels: snowflakeArray,
        })
        .default({}),
    })
    .default({}),
});

export type BotConfig = z.infer<typeof botConfigSchema>;
export type RoleGroupConfig = z.infer<typeof roleGroupSchema>;

export function isValidSnowflake(id: string | undefined | null): id is string {
  if (!id) return false;
  return /^\d{17,20}$/.test(id) && !/^0+$/.test(id);
}

export class ConfigManager {
  private current: BotConfig;

  constructor(private readonly filePath: string) {
    this.current = this.readAndValidate();
  }

  get config(): BotConfig {
    return this.current;
  }

  reload(): BotConfig {
    const next = this.readAndValidate();
    this.current = next;
    return next;
  }

  /**
   * Returns the complete set of Discord role IDs managed exclusively by the sync module:
   * linkedRole, all roleSync.groups roles, playingRoleId, and all statusRoles.servers roles.
   */
  getManagedRoleIds(): Set<string> {
    const ids = new Set<string>();
    const cfg = this.current;

    if (isValidSnowflake(cfg.roleSync.linkedRole)) {
      ids.add(cfg.roleSync.linkedRole);
    }
    for (const groupCfg of Object.values(cfg.roleSync.groups)) {
      if (isValidSnowflake(groupCfg.role)) {
        ids.add(groupCfg.role);
      }
    }
    if (isValidSnowflake(cfg.statusRoles.playingRoleId)) {
      ids.add(cfg.statusRoles.playingRoleId);
    }
    for (const srvCfg of Object.values(cfg.statusRoles.servers)) {
      if (isValidSnowflake(srvCfg.roleId)) {
        ids.add(srvCfg.roleId);
      }
    }
    return ids;
  }

  isDiscordSrvChannel(channelId: string): boolean {
    return this.current.discordSrvChannels.includes(channelId);
  }

  private readAndValidate(): BotConfig {
    if (!fs.existsSync(this.filePath)) {
      throw new Error(`Configuration file not found: ${this.filePath}`);
    }
    const raw = fs.readFileSync(this.filePath, 'utf8');
    const parsed = YAML.parse(raw) ?? {};
    const result = botConfigSchema.safeParse(parsed);
    if (!result.success) {
      const issues = result.error.issues
        .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
        .join('\n');
      throw new Error(`Invalid config.yml:\n${issues}`);
    }

    // Normalize group keys & server keys to lowercase for deterministic lookups
    const normalizedGroups: Record<string, RoleGroupConfig> = {};
    for (const [k, v] of Object.entries(result.data.roleSync.groups)) {
      normalizedGroups[k.toLowerCase()] = v;
    }
    result.data.roleSync.groups = normalizedGroups;

    const normalizedServers: Record<string, { roleId: string; displayName: string }> = {};
    for (const [k, v] of Object.entries(result.data.statusRoles.servers)) {
      normalizedServers[k.toLowerCase()] = v;
    }
    result.data.statusRoles.servers = normalizedServers;

    return result.data;
  }
}
