import { Client, Guild, GuildMember, Message, PermissionFlagsBits, TextChannel } from 'discord.js';
import { BotConfig, ConfigManager } from '../config/configManager';
import { LocaleManager } from '../config/locale';
import { ModerationRepository } from '../database/repositories/moderationRepo';
import { formatDurationUk } from '../utils/duration';
import {
  domainMatches,
  extractDiscordInviteCodes,
  extractLinks,
} from '../utils/urlExtractor';
import { LogService } from './logService';
import { PermissionService } from './permissionService';
import { PhishingService } from './phishingService';

export type AntiSpamRuleKey =
  | 'flood'
  | 'duplicates'
  | 'mentions'
  | 'everyone'
  | 'invites'
  | 'phishing'
  | 'blacklist'
  | 'whitelist'
  | 'badWords';

export interface AntiSpamViolation {
  rule: AntiSpamRuleKey;
  detail: string;
}

const HOMOGLYPH_MAP: Record<string, string> = {
  a: 'а',
  e: 'е',
  o: 'о',
  p: 'р',
  c: 'с',
  x: 'х',
  y: 'у',
  k: 'к',
  m: 'м',
  t: 'т',
  h: 'н',
  b: 'в',
  i: 'і',
  '0': 'о',
  '3': 'з',
  '@': 'а',
};

/**
 * Normalizes text for UA/RU forbidden word matching, unifying common Latin/digit
 * lookalikes with Cyrillic characters while stripping zero-width characters.
 */
export function normalizeForBadWords(input: string): string {
  const cleaned = input
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');

  let out = '';
  for (const ch of cleaned) {
    out += HOMOGLYPH_MAP[ch] ?? ch;
  }
  return out;
}

/**
 * Matches a normalized message against configured UA/RU bad words.
 * Supports trailing `*` for prefix stems (e.g. `мат*`) and exact whole words.
 */
export function findMatchedBadWord(content: string, words: string[]): string | null {
  if (!content || words.length === 0) return null;
  const normalized = normalizeForBadWords(content);
  const tokens = normalized.split(/[^а-яіїєґa-z0-9]+/i).filter(Boolean);
  if (tokens.length === 0) return null;

  for (const rawPattern of words) {
    const trimmed = rawPattern.trim();
    if (!trimmed) continue;

    if (trimmed.endsWith('*') && trimmed.length > 1) {
      const stem = normalizeForBadWords(trimmed.slice(0, -1));
      if (stem && tokens.some((tok) => tok.startsWith(stem))) {
        return trimmed;
      }
    } else {
      const needle = normalizeForBadWords(trimmed);
      if (needle && tokens.includes(needle)) {
        return trimmed;
      }
    }
  }

  return null;
}

/**
 * Pure link inspection helper (used by both live service and unit tests).
 */
export function evaluateLinksViolation(
  content: string,
  config: BotConfig,
  isPhishingDomain: (domain: string) => boolean,
  ownDiscordInviteDomainsAllowed = false
): AntiSpamViolation | null {
  const links = extractLinks(content);
  if (links.length === 0) return null;

  const linkCfg = config.antispam.links;

  for (const { domain } of links) {
    // Always check phishing feeds + custom blacklist first
    if (linkCfg.phishing.enabled && isPhishingDomain(domain)) {
      return { rule: 'phishing', detail: domain };
    }
    if (linkCfg.blacklistedDomains.some((blocked) => domainMatches(domain, blocked))) {
      return { rule: 'blacklist', detail: domain };
    }

    if (linkCfg.mode === 'whitelist') {
      const isDiscordInviteDomain =
        ownDiscordInviteDomainsAllowed &&
        (domain === 'discord.gg' || domain === 'discord.com' || domain === 'discordapp.com');
      const isAllowed =
        isDiscordInviteDomain ||
        linkCfg.whitelistedDomains.some((allowed) => domainMatches(domain, allowed));
      if (!isAllowed) {
        return { rule: 'whitelist', detail: domain };
      }
    }
  }

  return null;
}

/**
 * Computes escalated timeout duration in seconds from offense count within the window.
 */
export function computeEscalatedTimeoutSeconds(
  priorOffensesCount: number,
  timeoutStepsMinutes: number[]
): number {
  if (timeoutStepsMinutes.length === 0) return 600;
  const idx = Math.min(Math.max(0, priorOffensesCount), timeoutStepsMinutes.length - 1);
  return timeoutStepsMinutes[idx] * 60;
}

interface DuplicateTrack {
  normalizedContent: string;
  count: number;
  lastTimestamp: number;
}

export class AntiSpamService {
  private readonly floodBuckets = new Map<string, number[]>();
  private readonly duplicateTracks = new Map<string, DuplicateTrack>();
  private readonly ownInviteCodes = new Set<string>();
  private readonly inviteGuildCache = new Map<string, { guildId: string | null; expiresAt: number }>();
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly client: Client,
    private readonly configManager: ConfigManager,
    private readonly locale: LocaleManager,
    private readonly permissionService: PermissionService,
    private readonly phishingService: PhishingService,
    private readonly moderationRepo: ModerationRepository,
    private readonly logService: LogService
  ) {}

  start(): void {
    this.stop();
    // Periodic memory cleanup for flood/duplicate tracking maps
    this.cleanupTimer = setInterval(() => this.pruneMemory(), 5 * 60 * 1000);
  }

  stop(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  async refreshOwnInvites(guild: Guild): Promise<void> {
    try {
      const invites = await guild.invites.fetch();
      this.ownInviteCodes.clear();
      for (const code of invites.keys()) {
        this.ownInviteCodes.add(code.toLowerCase());
      }
      if (guild.vanityURLCode) {
        this.ownInviteCodes.add(guild.vanityURLCode.toLowerCase());
      }
      console.log(`[AntiSpamService] Cached ${this.ownInviteCodes.size} own guild invite codes.`);
    } catch (err) {
      console.warn(
        '[AntiSpamService] Could not fetch guild invites (check ManageGuild permission):',
        err instanceof Error ? err.message : err
      );
    }
  }

  addOwnInviteCode(code: string): void {
    this.ownInviteCodes.add(code.toLowerCase());
  }

  removeOwnInviteCode(code: string): void {
    this.ownInviteCodes.delete(code.toLowerCase());
  }

  async handleMessage(message: Message, isEdit = false): Promise<void> {
    if (!message.guild || !message.member) return;
    if (message.author.bot || message.webhookId) return;

    const cfg = this.configManager.config;
    if (!cfg.antispam.enabled) return;

    // HARD RULE (Section 3.2): Never touch DiscordSRV chat channels at all!
    if (this.configManager.isDiscordSrvChannel(message.channelId)) return;

    const member = message.member;

    // Staff & Admin are globally exempt from antispam
    if (this.permissionService.isStaff(member)) return;
    if (this.isGloballyExempt(member, message.channelId, cfg)) return;

    const violation = await this.inspectMessage(message, member, cfg, isEdit);
    if (!violation) return;

    await this.enforceViolation(message, member, violation, cfg);
  }

  private async inspectMessage(
    message: Message,
    member: GuildMember,
    cfg: BotConfig,
    isEdit: boolean
  ): Promise<AntiSpamViolation | null> {
    const asCfg = cfg.antispam;
    const content = message.content ?? '';
    const userKey = `${message.guildId}:${member.id}`;
    const now = Date.now();

    // 1. Flood (only on new messages, not edits)
    if (!isEdit && asCfg.flood.enabled && !this.isFilterExempt(member, message.channelId, asCfg.flood)) {
      const windowMs = asCfg.flood.windowSeconds * 1000;
      const bucket = (this.floodBuckets.get(userKey) ?? []).filter((ts) => now - ts <= windowMs);
      bucket.push(now);
      this.floodBuckets.set(userKey, bucket);

      if (bucket.length > asCfg.flood.maxMessages) {
        this.floodBuckets.set(userKey, []);
        return {
          rule: 'flood',
          detail: `${bucket.length} повідомлень за ${asCfg.flood.windowSeconds} сек.`,
        };
      }
    }

    // 2. Duplicate consecutive messages (only on new messages)
    if (
      !isEdit &&
      asCfg.duplicates.enabled &&
      !this.isFilterExempt(member, message.channelId, asCfg.duplicates)
    ) {
      const normalized = content.trim().toLowerCase().replace(/\s+/g, ' ');
      if (normalized.length > 0) {
        const prev = this.duplicateTracks.get(userKey);
        const windowMs = asCfg.duplicates.windowSeconds * 1000;
        if (prev && prev.normalizedContent === normalized && now - prev.lastTimestamp <= windowMs) {
          prev.count += 1;
          prev.lastTimestamp = now;
          if (prev.count >= asCfg.duplicates.maxConsecutive) {
            this.duplicateTracks.delete(userKey);
            return {
              rule: 'duplicates',
              detail: `${prev.count} однакових повідомлень підряд`,
            };
          }
        } else {
          this.duplicateTracks.set(userKey, {
            normalizedContent: normalized,
            count: 1,
            lastTimestamp: now,
          });
        }
      }
    }

    // 3. Mass mentions & @everyone / @here
    if (asCfg.mentions.enabled && !this.isFilterExempt(member, message.channelId, asCfg.mentions)) {
      if (
        asCfg.mentions.blockEveryoneHere &&
        !member.permissions.has(PermissionFlagsBits.MentionEveryone) &&
        (message.mentions.everyone || /@(?:everyone|here)\b/i.test(content))
      ) {
        return {
          rule: 'everyone',
          detail: '@everyone / @here',
        };
      }

      const rawMatches = content.match(/<@!?\d+>|<@&\d+>/g) ?? [];
      const uniqueCount = message.mentions.users.size + message.mentions.roles.size;
      const effectiveMentions = Math.max(uniqueCount, rawMatches.length);
      if (effectiveMentions > asCfg.mentions.maxMentions) {
        return {
          rule: 'mentions',
          detail: `${effectiveMentions} згадувань (ліміт: ${asCfg.mentions.maxMentions})`,
        };
      }
    }

    // 4. Foreign Discord invites (own OBLIVION invites are permitted)
    let hasOwnInviteOnly = false;
    if (asCfg.invites.enabled && !this.isFilterExempt(member, message.channelId, asCfg.invites)) {
      const inviteCodes = extractDiscordInviteCodes(content);
      if (inviteCodes.length > 0) {
        hasOwnInviteOnly = true;
        for (const code of inviteCodes) {
          const isOwn = await this.isOwnGuildInvite(code, message.guild!.id);
          if (!isOwn) {
            return {
              rule: 'invites',
              detail: `discord.gg/${code}`,
            };
          }
        }
      }
    }

    // 5. Phishing & links (blacklist / whitelist modes)
    if (asCfg.links.enabled && !this.isFilterExempt(member, message.channelId, asCfg.links)) {
      const linkViolation = evaluateLinksViolation(
        content,
        cfg,
        (domain) => this.phishingService.isPhishingDomain(domain),
        hasOwnInviteOnly
      );
      if (linkViolation) {
        return linkViolation;
      }
    }

    // 6. Custom UA/RU forbidden words
    if (
      asCfg.badWords.enabled &&
      asCfg.badWords.words.length > 0 &&
      !this.isFilterExempt(member, message.channelId, asCfg.badWords)
    ) {
      const matched = findMatchedBadWord(content, asCfg.badWords.words);
      if (matched) {
        return {
          rule: 'badWords',
          detail: `збіг із фільтром (${matched})`,
        };
      }
    }

    return null;
  }

  private async enforceViolation(
    message: Message,
    member: GuildMember,
    violation: AntiSpamViolation,
    cfg: BotConfig
  ): Promise<void> {
    const guildId = message.guildId!;

    // Delete violating message
    await message.delete().catch((err) => {
      console.warn(`[AntiSpamService] Failed to delete message ${message.id}:`, err);
    });

    // Compute escalated timeout duration based on recent infractions
    const priorOffenses = await this.moderationRepo.countRecentAntispamInfractions(
      guildId,
      member.id,
      cfg.antispam.escalationWindowMinutes
    );
    const timeoutSeconds = computeEscalatedTimeoutSeconds(
      priorOffenses,
      cfg.antispam.timeoutStepsMinutes
    );
    const ruleLabel = this.locale.t(`moderation.rules.${violation.rule}`);
    const durationText = formatDurationUk(timeoutSeconds);

    let timeoutApplied = false;
    if (member.moderatable) {
      try {
        await member.timeout(timeoutSeconds * 1000, `Антиспам: ${ruleLabel} (${violation.detail})`);
        timeoutApplied = true;
      } catch (err) {
        console.warn(`[AntiSpamService] Failed to timeout ${member.id}:`, err);
      }
    }

    // Record infraction in PostgreSQL
    await this.moderationRepo.recordInfraction({
      guildId,
      userDiscordId: member.id,
      moderatorId: this.client.user?.id ?? null,
      infractionType: 'ANTISPAM',
      ruleName: violation.rule,
      reason: violation.detail,
      durationSec: timeoutApplied ? timeoutSeconds : 0,
      channelId: message.channelId,
    });

    // Optional short-lived notice in channel
    if (cfg.antispam.noticeDeleteSeconds > 0 && 'send' in message.channel) {
      try {
        const noticeText = timeoutApplied
          ? this.locale.t('moderation.antispamNotice', {
              userId: member.id,
              rule: ruleLabel,
              duration: durationText,
            })
          : this.locale.t('moderation.antispamNoticeNoTimeout', {
              userId: member.id,
              rule: ruleLabel,
            });

        const sent = await (message.channel as TextChannel).send({ content: noticeText });
        setTimeout(() => {
          void sent.delete().catch(() => {});
        }, cfg.antispam.noticeDeleteSeconds * 1000);
      } catch {
        // Ignore send errors
      }
    }

    // Log detailed entry to moderation log channel
    const excerpt = (message.content || '—').slice(0, 500);
    await this.logService.send('moderation', {
      title: this.locale.t('logs.antispamTitle'),
      color: 0xed4245,
      fields: [
        { name: 'Порушник', value: `<@${member.id}> (\`${member.user.tag}\`)`, inline: true },
        { name: 'Канал', value: `<#${message.channelId}>`, inline: true },
        { name: 'Фільтр', value: `${ruleLabel} (${violation.detail})`, inline: false },
        {
          name: 'Покарання',
          value: timeoutApplied
            ? `Видалення + таймаут **${durationText}** (порушення #${priorOffenses + 1})`
            : 'Видалення повідомлення (таймаут не застосовано)',
          inline: false,
        },
        { name: 'Повідомлення', value: `\`\`\`\n${excerpt.replace(/```/g, "'''")}\n\`\`\``, inline: false },
      ],
    });
  }

  private async isOwnGuildInvite(code: string, guildId: string): Promise<boolean> {
    const lower = code.toLowerCase();
    if (this.ownInviteCodes.has(lower)) {
      return true;
    }

    const cached = this.inviteGuildCache.get(lower);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.guildId === guildId;
    }

    try {
      const invite = await this.client.fetchInvite(code);
      const inviteGuildId = invite.guild?.id ?? null;
      this.inviteGuildCache.set(lower, {
        guildId: inviteGuildId,
        expiresAt: Date.now() + 10 * 60 * 1000,
      });
      if (inviteGuildId === guildId) {
        this.ownInviteCodes.add(lower);
        return true;
      }
      return false;
    } catch {
      // Invalid or expired foreign invite — still treat as not belonging to OBLIVION
      this.inviteGuildCache.set(lower, {
        guildId: null,
        expiresAt: Date.now() + 5 * 60 * 1000,
      });
      return false;
    }
  }

  private isGloballyExempt(member: GuildMember, channelId: string, cfg: BotConfig): boolean {
    if (cfg.antispam.exemptChannels.includes(channelId)) return true;
    return cfg.antispam.exemptRoles.some((roleId) => member.roles.cache.has(roleId));
  }

  private isFilterExempt(
    member: GuildMember,
    channelId: string,
    filter: { exemptRoles: string[]; exemptChannels: string[] }
  ): boolean {
    if (filter.exemptChannels.includes(channelId)) return true;
    return filter.exemptRoles.some((roleId) => member.roles.cache.has(roleId));
  }

  private pruneMemory(): void {
    const now = Date.now();
    const maxFloodAge = this.configManager.config.antispam.flood.windowSeconds * 1000 * 2;
    for (const [key, timestamps] of this.floodBuckets.entries()) {
      const fresh = timestamps.filter((t) => now - t <= maxFloodAge);
      if (fresh.length === 0) {
        this.floodBuckets.delete(key);
      } else {
        this.floodBuckets.set(key, fresh);
      }
    }

    const maxDupAge = this.configManager.config.antispam.duplicates.windowSeconds * 1000 * 2;
    for (const [key, track] of this.duplicateTracks.entries()) {
      if (now - track.lastTimestamp > maxDupAge) {
        this.duplicateTracks.delete(key);
      }
    }

    for (const [code, entry] of this.inviteGuildCache.entries()) {
      if (entry.expiresAt <= now) {
        this.inviteGuildCache.delete(code);
      }
    }
  }
}
