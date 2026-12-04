import {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  Client,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
} from 'discord.js';
import { BotEnv } from '../config/env';
import { ConfigManager } from '../config/configManager';
import { LocaleManager } from '../config/locale';
import { DatabasePool } from '../database/pool';
import { LinkRepository } from '../database/repositories/linkRepo';
import { ModerationRepository } from '../database/repositories/moderationRepo';
import { SyncEventRepository } from '../database/repositories/syncEventRepo';
import { TicketRepository } from '../database/repositories/ticketRepo';
import { AccessLevel, PermissionService } from '../services/permissionService';
import { LogService } from '../services/logService';
import { SyncService } from '../services/syncService';
import type { TicketService } from '../services/ticketService';
import type { PhishingService } from '../services/phishingService';
import type { AutoModService } from '../services/automodService';
import type { AntiSpamService } from '../services/antispamService';

export interface BotContext {
  client: Client;
  env: BotEnv;
  configManager: ConfigManager;
  locale: LocaleManager;
  db: DatabasePool;
  linkRepo: LinkRepository;
  syncEventRepo: SyncEventRepository;
  ticketRepo: TicketRepository;
  moderationRepo: ModerationRepository;
  logService: LogService;
  permissionService: PermissionService;
  syncService: SyncService;
  ticketService: TicketService;
  phishingService: PhishingService;
  autoModService: AutoModService;
  antiSpamService: AntiSpamService;
  startedAt: Date;
}

export type SlashCommandData =
  | SlashCommandBuilder
  | SlashCommandOptionsOnlyBuilder
  | SlashCommandSubcommandsOnlyBuilder;

export interface BotCommand {
  data: SlashCommandData;
  access: AccessLevel;
  execute(interaction: ChatInputCommandInteraction, ctx: BotContext): Promise<void>;
  autocomplete?(interaction: AutocompleteInteraction, ctx: BotContext): Promise<void>;
}
