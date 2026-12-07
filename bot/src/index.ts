import { Client, Events, GatewayIntentBits, Partials } from 'discord.js';
import { buildCommandCollection, registerGuildCommands } from './commands/registry';
import { BotContext } from './commands/types';
import { ConfigManager } from './config/configManager';
import { loadEnv } from './config/env';
import { LocaleManager } from './config/locale';
import { PgEventListener } from './database/listener';
import { DatabasePool } from './database/pool';
import { LinkRepository } from './database/repositories/linkRepo';
import { ModerationRepository } from './database/repositories/moderationRepo';
import { SyncEventRepository } from './database/repositories/syncEventRepo';
import { TicketRepository } from './database/repositories/ticketRepo';
import { registerBotEvents } from './events/registerEvents';
import { AntiSpamService } from './services/antispamService';
import { AutoModService } from './services/automodService';
import { LogService } from './services/logService';
import { PermissionService } from './services/permissionService';
import { PhishingService } from './services/phishingService';
import { SyncService } from './services/syncService';
import { TicketService } from './services/ticketService';

async function main(): Promise<void> {
  const startedAt = new Date();
  console.log('[OBLIVION Bot] Starting up...');

  const env = loadEnv();
  const configManager = new ConfigManager(env.configPath);
  const locale = new LocaleManager(env.localePath);

  const db = new DatabasePool(env);
  await db.initSchema();
  console.log('[OBLIVION Bot] PostgreSQL schema initialized.');

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildInvites,
      GatewayIntentBits.AutoModerationConfiguration,
    ],
    partials: [Partials.Message, Partials.Channel, Partials.GuildMember],
  });

  const linkRepo = new LinkRepository(db.pool);
  const syncEventRepo = new SyncEventRepository(db.pool);
  const ticketRepo = new TicketRepository(db.pool);
  const moderationRepo = new ModerationRepository(db.pool);

  const logService = new LogService(client, configManager);
  const permissionService = new PermissionService(configManager);
  const syncService = new SyncService(
    client,
    env,
    configManager,
    locale,
    linkRepo,
    syncEventRepo,
    logService
  );
  const ticketService = new TicketService(
    configManager,
    locale,
    ticketRepo,
    linkRepo,
    permissionService,
    logService
  );
  const phishingService = new PhishingService(configManager);
  const autoModService = new AutoModService(configManager, locale, permissionService);
  const antiSpamService = new AntiSpamService(
    client,
    configManager,
    locale,
    permissionService,
    phishingService,
    moderationRepo,
    logService
  );

  const ctx: BotContext = {
    client,
    env,
    configManager,
    locale,
    db,
    linkRepo,
    syncEventRepo,
    ticketRepo,
    moderationRepo,
    logService,
    permissionService,
    syncService,
    ticketService,
    phishingService,
    autoModService,
    antiSpamService,
    startedAt,
  };

  const commands = buildCommandCollection();
  registerBotEvents(ctx, commands);

  const timers: NodeJS.Timeout[] = [];
  let pgListener: PgEventListener | null = null;

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`[OBLIVION Bot] Logged in as ${readyClient.user.tag}`);

    // Bot (application) owner is always a bot admin
    try {
      const app = await readyClient.application.fetch();
      const owner = app.owner;
      const ownerIds: string[] = [];
      if (owner) {
        if ('members' in owner) {
          for (const m of owner.members.values()) ownerIds.push(m.id);
        } else {
          ownerIds.push(owner.id);
        }
      }
      permissionService.setBotOwnerIds(ownerIds);
      console.log(`[OBLIVION Bot] Bot owner admin IDs: ${ownerIds.join(', ') || 'none'}`);
    } catch (err) {
      await logService.logError('Fetch application owner', err);
    }

    try {
      await registerGuildCommands(env, commands);
    } catch (err) {
      await logService.logError('Slash command registration', err);
    }

    // Start anti-spam & phishing feed updater
    antiSpamService.start();
    void phishingService.start().catch((err) => {
      void logService.logError('PhishingService startup', err);
    });

    // Fetch guild once for AutoMod sync & own invite cache
    try {
      const guild = await readyClient.guilds.fetch(env.discordGuildId);
      await antiSpamService.refreshOwnInvites(guild);
      const amStatus = await autoModService.syncNativeAutoModRule(guild);
      console.log(`[AutoModService] ${amStatus}`);
    } catch (err) {
      await logService.logError('Guild initialization', err);
    }

    // Start PostgreSQL LISTEN channel for real-time Velocity plugin events
    pgListener = new PgEventListener(env, {
      onNotification: () => {
        void syncService.drainUnprocessedEvents();
      },
      onConnected: (isReconnect) => {
        void (async () => {
          await syncService.drainUnprocessedEvents();
          if (isReconnect) {
            console.log('[OBLIVION Bot] PostgreSQL reconnected — running full resync.');
            await syncService.fullResync({ triggerPluginRefresh: true });
          }
        })();
      },
      onError: (err) => {
        console.error('[PgListener] Error:', err.message);
      },
    });
    await pgListener.start();

    // Catch up missed events & run initial full resync on startup
    try {
      await syncService.drainUnprocessedEvents();
      const summary = await syncService.fullResync({ triggerPluginRefresh: true });
      console.log(
        `[OBLIVION Bot] Startup resync finished: total=${summary.total}, updated=${summary.updated}, errors=${summary.errors}`
      );
    } catch (err) {
      await logService.logError('Startup resync', err);
    }

    // Periodic 10-minute reconciliation & temporary group expiry check
    const periodicMs = configManager.config.linking.periodicSyncMinutes * 60 * 1000;
    timers.push(
      setInterval(() => {
        void syncService.drainUnprocessedEvents();
        void syncService
          .fullResync({ triggerPluginRefresh: true })
          .catch((err) => logService.logError('Periodic fullResync', err));
      }, periodicMs)
    );

    // Periodic plugin connectivity heartbeat check (every 2 minutes)
    timers.push(
      setInterval(() => {
        void syncService.checkPluginHeartbeat();
      }, 2 * 60 * 1000)
    );

    // Daily cleanup of processed sync_events & bot_requests older than 7 days
    timers.push(
      setInterval(() => {
        void syncEventRepo.pruneOldEvents(7).catch((err) => {
          console.warn('[DB Cleanup] Failed to prune old events:', err);
        });
      }, 24 * 60 * 60 * 1000)
    );
  });

  // Global resilience handlers
  process.on('unhandledRejection', (reason) => {
    void logService.logError('unhandledRejection', reason);
  });

  process.on('uncaughtException', (err) => {
    console.error('[OBLIVION Bot] Uncaught exception:', err);
    void logService.logError('uncaughtException', err);
  });

  // Graceful shutdown for Pterodactyl stop/restart signals
  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[OBLIVION Bot] Received ${signal}, shutting down gracefully...`);
    for (const timer of timers) {
      clearInterval(timer);
    }
    antiSpamService.stop();
    phishingService.stop();
    if (pgListener) {
      await pgListener.stop();
    }
    client.destroy();
    await db.close();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  await client.login(env.discordToken);
}

void main().catch((err) => {
  console.error('[OBLIVION Bot] Fatal startup error:', err);
  process.exit(1);
});
