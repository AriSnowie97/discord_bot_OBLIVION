package ua.oblivion.link;

import com.google.gson.JsonObject;
import com.google.inject.Inject;
import com.velocitypowered.api.command.CommandManager;
import com.velocitypowered.api.command.CommandMeta;
import com.velocitypowered.api.event.Subscribe;
import com.velocitypowered.api.event.proxy.ProxyInitializeEvent;
import com.velocitypowered.api.event.proxy.ProxyShutdownEvent;
import com.velocitypowered.api.plugin.Dependency;
import com.velocitypowered.api.plugin.Plugin;
import com.velocitypowered.api.plugin.annotation.DataDirectory;
import com.velocitypowered.api.proxy.ProxyServer;
import com.velocitypowered.api.scheduler.ScheduledTask;
import org.slf4j.Logger;
import ua.oblivion.link.commands.LinkCommand;
import ua.oblivion.link.commands.UnlinkCommand;
import ua.oblivion.link.config.PluginConfig;
import ua.oblivion.link.database.BotRequestListener;
import ua.oblivion.link.database.DatabaseManager;
import ua.oblivion.link.listeners.VelocityEventListener;
import ua.oblivion.link.luckperms.LuckPermsBridge;

import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

@Plugin(
        id = "oblivionlink",
        name = "OblivionLink",
        version = "1.0.0",
        description = "OBLIVION Discord Bot integration plugin (account link, LuckPerms roles, online status)",
        authors = {"OBLIVION"},
        dependencies = {
                @Dependency(id = "luckperms")
        }
)
public final class OblivionLinkPlugin {

    private final ProxyServer proxy;
    private final Logger logger;
    private final Path dataDirectory;
    private final Instant proxyStartedAt = Instant.now();

    private PluginConfig config;
    private DatabaseManager db;
    private LuckPermsBridge luckPermsBridge;
    private BotRequestListener botRequestListener;
    private final List<ScheduledTask> scheduledTasks = new ArrayList<>();

    @Inject
    public OblivionLinkPlugin(ProxyServer proxy, Logger logger, @DataDirectory Path dataDirectory) {
        this.proxy = proxy;
        this.logger = logger;
        this.dataDirectory = dataDirectory;
    }

    @Subscribe
    public void onProxyInitialize(ProxyInitializeEvent event) {
        try {
            config = PluginConfig.load(dataDirectory, logger);
            db = new DatabaseManager(config, logger);

            // Clear any stale online_players left over from an unexpected proxy crash
            db.clearAllOnlinePlayers();

            luckPermsBridge = new LuckPermsBridge(this, db, logger);

            // Register Velocity player lifecycle listeners
            proxy.getEventManager().register(this, new VelocityEventListener(db, luckPermsBridge, logger));

            // Register /link and /unlink proxy-wide commands (available on HUB, VOID, ORIGIN, etc.)
            CommandManager cmdManager = proxy.getCommandManager();
            CommandMeta linkMeta = cmdManager.metaBuilder("link").plugin(this).build();
            cmdManager.register(linkMeta, new LinkCommand(config, db, luckPermsBridge, logger));

            CommandMeta unlinkMeta = cmdManager.metaBuilder("unlink").plugin(this).build();
            cmdManager.register(unlinkMeta, new UnlinkCommand(config, db, logger));

            // Start PostgreSQL LISTEN thread for bot -> plugin requests
            botRequestListener = new BotRequestListener(proxy, config, db, luckPermsBridge, logger);
            botRequestListener.start();

            // Send initial heartbeat & notify Discord bot that proxy started
            db.updateHeartbeat(config.getPluginId(), proxy.getPlayerCount(), proxyStartedAt);
            JsonObject startedPayload = new JsonObject();
            startedPayload.addProperty("pluginId", config.getPluginId());
            db.emitSyncEvent("PROXY_STARTED", null, null, startedPayload);

            // Periodic heartbeat task (default 30s)
            scheduledTasks.add(
                    proxy.getScheduler()
                            .buildTask(this, () ->
                                    db.updateHeartbeat(config.getPluginId(), proxy.getPlayerCount(), proxyStartedAt)
                            )
                            .repeat(Duration.ofSeconds(config.getHeartbeatSeconds()))
                            .schedule()
            );

            // Periodic LuckPerms audit task (default 10m) to expire temporary groups even when offline
            scheduledTasks.add(
                    proxy.getScheduler()
                            .buildTask(this, () -> luckPermsBridge.auditAllLinkedUsers())
                            .delay(Duration.ofSeconds(60))
                            .repeat(Duration.ofSeconds(config.getPeriodicGroupSyncSeconds()))
                            .schedule()
            );

            logger.info("OblivionLink initialized successfully (PostgreSQL: {}:{}/{}).",
                    config.getDbHost(), config.getDbPort(), config.getDbName());
        } catch (Exception e) {
            logger.error("Failed to initialize OblivionLink! Check plugins/oblivionlink/config.yml:", e);
        }
    }

    @Subscribe
    public void onProxyShutdown(ProxyShutdownEvent event) {
        logger.info("Shutting down OblivionLink...");

        for (ScheduledTask task : scheduledTasks) {
            task.cancel();
        }
        scheduledTasks.clear();

        if (botRequestListener != null) {
            botRequestListener.stop();
        }
        if (luckPermsBridge != null) {
            luckPermsBridge.close();
        }
        if (db != null) {
            try {
                db.clearAllOnlinePlayers();
                JsonObject payload = new JsonObject();
                payload.addProperty("pluginId", config != null ? config.getPluginId() : "velocity-main");
                db.emitSyncEvent("PROXY_STOPPED", null, null, payload);
            } catch (Exception e) {
                logger.warn("Error clearing online_players on shutdown: {}", e.getMessage());
            } finally {
                db.close();
            }
        }
    }
}
