package ua.oblivion.link.database;

import com.google.gson.JsonObject;
import com.velocitypowered.api.proxy.Player;
import com.velocitypowered.api.proxy.ProxyServer;
import org.postgresql.PGConnection;
import org.slf4j.Logger;
import ua.oblivion.link.config.PluginConfig;
import ua.oblivion.link.luckperms.LuckPermsBridge;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Dedicated daemon thread holding a raw PostgreSQL connection executing
 * LISTEN oblivion_bot_to_mc so Discord admin/staff commands (/sync, /link-admin force, /unlink)
 * get immediate responses from the Velocity proxy without opening any HTTP/TCP port.
 */
public final class BotRequestListener {

    private final ProxyServer proxy;
    private final PluginConfig config;
    private final DatabaseManager db;
    private final LuckPermsBridge luckPermsBridge;
    private final Logger logger;

    private final AtomicBoolean running = new AtomicBoolean(false);
    private Thread listenerThread;
    private volatile Connection activeConnection;

    public BotRequestListener(
            ProxyServer proxy,
            PluginConfig config,
            DatabaseManager db,
            LuckPermsBridge luckPermsBridge,
            Logger logger
    ) {
        this.proxy = proxy;
        this.config = config;
        this.db = db;
        this.luckPermsBridge = luckPermsBridge;
        this.logger = logger;
    }

    public void start() {
        if (!running.compareAndSet(false, true)) {
            return;
        }
        listenerThread = new Thread(this::runLoop, "OblivionLink-PG-Listener");
        listenerThread.setDaemon(true);
        listenerThread.start();
    }

    public void stop() {
        running.set(false);
        Connection conn = activeConnection;
        if (conn != null) {
            try {
                conn.close();
            } catch (SQLException ignored) {
            }
        }
        if (listenerThread != null) {
            listenerThread.interrupt();
        }
    }

    private void runLoop() {
        long backoffMs = 1000L;

        while (running.get()) {
            try (Connection conn = db.openRawListenConnection()) {
                activeConnection = conn;
                try (Statement st = conn.createStatement()) {
                    st.execute("LISTEN " + DatabaseManager.CHANNEL_BOT_TO_MC);
                }
                PGConnection pgConn = conn.unwrap(PGConnection.class);
                backoffMs = 1000L;
                logger.info("Listening on PostgreSQL channel '{}'", DatabaseManager.CHANNEL_BOT_TO_MC);

                // Drain any pending requests queued while proxy/listener was reconnecting
                drainPendingRequests();

                long lastKeepalive = System.currentTimeMillis();
                while (running.get() && !conn.isClosed()) {
                    // Wait up to 5 seconds for notifications from Discord bot
                    org.postgresql.PGNotification[] notifications = pgConn.getNotifications(5000);
                    if (notifications != null && notifications.length > 0) {
                        drainPendingRequests();
                    }

                    long now = System.currentTimeMillis();
                    if (now - lastKeepalive >= 30_000L) {
                        try (Statement ping = conn.createStatement()) {
                            ping.execute("SELECT 1");
                        }
                        lastKeepalive = now;
                        // Fallback poll in case a notification was missed
                        drainPendingRequests();
                    }
                }
            } catch (SQLException e) {
                if (running.get()) {
                    logger.warn("PostgreSQL LISTEN connection error: {}. Reconnecting in {}ms...",
                            e.getMessage(), backoffMs);
                    sleepQuietly(backoffMs);
                    backoffMs = Math.min(backoffMs * 2L, 30_000L);
                }
            } catch (Exception e) {
                if (running.get()) {
                    logger.error("Unexpected error in BotRequestListener: {}", e.getMessage());
                    sleepQuietly(backoffMs);
                    backoffMs = Math.min(backoffMs * 2L, 30_000L);
                }
            } finally {
                activeConnection = null;
            }
        }
    }

    private void drainPendingRequests() {
        try {
            List<DatabaseManager.BotRequestRow> pending = db.fetchPendingBotRequests();
            for (DatabaseManager.BotRequestRow req : pending) {
                processRequest(req);
            }
        } catch (SQLException e) {
            logger.warn("Failed to fetch pending bot_requests: {}", e.getMessage());
        }
    }

    private void processRequest(DatabaseManager.BotRequestRow req) {
        try {
            switch (req.requestType()) {
                case "REQUEST_PLAYER_SYNC" -> handlePlayerSync(req);
                case "REQUEST_FORCE_LINK" -> handleForceLink(req);
                case "REQUEST_FULL_REFRESH" -> handleFullRefresh(req);
                case "UNLINK_FROM_DISCORD" -> handleUnlinkFromDiscord(req);
                default -> {
                    JsonObject err = new JsonObject();
                    err.addProperty("message", "Unknown requestType: " + req.requestType());
                    db.completeBotRequest(req.id(), "FAILED", err);
                }
            }
        } catch (Exception e) {
            logger.error("Error processing bot request #{} ({}): {}", req.id(), req.requestType(), e.getMessage());
            try {
                JsonObject err = new JsonObject();
                err.addProperty("message", e.getMessage() != null ? e.getMessage() : "Internal plugin error");
                db.completeBotRequest(req.id(), "FAILED", err);
            } catch (SQLException ignored) {
            }
        }
    }

    private void handlePlayerSync(DatabaseManager.BotRequestRow req) throws SQLException {
        String mcUuidStr = getString(req.payload(), "mcUuid");
        if (mcUuidStr == null) {
            JsonObject err = new JsonObject();
            err.addProperty("message", "Missing mcUuid");
            db.completeBotRequest(req.id(), "FAILED", err);
            return;
        }
        UUID uuid = UUID.fromString(mcUuidStr);
        Optional<Player> onlinePlayer = proxy.getPlayer(uuid);
        String fallbackName = onlinePlayer.map(Player::getUsername).orElse(mcUuidStr);

        LuckPermsBridge.UserGroupSnapshot snap = luckPermsBridge.syncByUuidAsync(uuid, fallbackName, false).join();

        if (onlinePlayer.isPresent()) {
            onlinePlayer.get().getCurrentServer().ifPresent(srv -> {
                try {
                    db.upsertOnlinePlayer(uuid, onlinePlayer.get().getUsername(), srv.getServerInfo().getName());
                } catch (SQLException ignored) {
                }
            });
        }

        JsonObject res = new JsonObject();
        res.addProperty("mcUuid", snap.uuid().toString());
        res.addProperty("mcName", snap.username());
        res.addProperty("primaryGroup", snap.primaryGroup());
        db.completeBotRequest(req.id(), "COMPLETED", res);
    }

    private void handleForceLink(DatabaseManager.BotRequestRow req) throws SQLException {
        String discordId = getString(req.payload(), "discordId");
        String mcNick = getString(req.payload(), "mcNick");
        String adminDiscordId = getString(req.payload(), "adminDiscordId");
        boolean overwrite = req.payload().has("overwrite") && req.payload().get("overwrite").getAsBoolean();

        if (discordId == null || mcNick == null) {
            JsonObject err = new JsonObject();
            err.addProperty("errorCode", "INVALID_ARGS");
            err.addProperty("message", "Некоректні параметри запиту.");
            db.completeBotRequest(req.id(), "FAILED", err);
            return;
        }

        // First check online players on Velocity; otherwise resolve via LuckPerms offline lookup
        Optional<Player> onlineOpt = proxy.getPlayer(mcNick);
        LuckPermsBridge.UserGroupSnapshot snap;

        if (onlineOpt.isPresent()) {
            Player p = onlineOpt.get();
            snap = luckPermsBridge.syncByUuidAsync(p.getUniqueId(), p.getUsername(), false).join();
            p.getCurrentServer().ifPresent(srv -> {
                try {
                    db.upsertOnlinePlayer(p.getUniqueId(), p.getUsername(), srv.getServerInfo().getName());
                } catch (SQLException ignored) {
                }
            });
        } else {
            Optional<LuckPermsBridge.UserGroupSnapshot> offlineOpt =
                    luckPermsBridge.lookupAndLoadByNameAsync(mcNick).join();
            if (offlineOpt.isEmpty()) {
                JsonObject err = new JsonObject();
                err.addProperty("errorCode", "PLAYER_NOT_FOUND");
                err.addProperty("message", "Гравця не знайдено у LuckPerms.");
                db.completeBotRequest(req.id(), "FAILED", err);
                return;
            }
            snap = offlineOpt.get();
        }

        DatabaseManager.ForceLinkResult result = db.forceLink(
                discordId,
                snap.uuid(),
                snap.username(),
                adminDiscordId != null ? adminDiscordId : "admin",
                overwrite
        );

        if (!result.success()) {
            JsonObject err = new JsonObject();
            err.addProperty("errorCode", result.errorCode());
            err.addProperty("message", result.message());
            db.completeBotRequest(req.id(), "FAILED", err);
            return;
        }

        onlineOpt.ifPresent(p -> p.sendMessage(config.message("linkForceNotify")));

        JsonObject ok = new JsonObject();
        ok.addProperty("mcUuid", snap.uuid().toString());
        ok.addProperty("mcName", snap.username());
        ok.addProperty("primaryGroup", snap.primaryGroup());
        db.completeBotRequest(req.id(), "COMPLETED", ok);
    }

    private void handleFullRefresh(DatabaseManager.BotRequestRow req) throws SQLException {
        // Re-sync online players table with live Velocity proxy state
        db.clearAllOnlinePlayers();
        for (Player player : proxy.getAllPlayers()) {
            player.getCurrentServer().ifPresent(srv -> {
                try {
                    db.upsertOnlinePlayer(
                            player.getUniqueId(),
                            player.getUsername(),
                            srv.getServerInfo().getName()
                    );
                } catch (SQLException ignored) {
                }
            });
        }

        // Audit all linked users in LuckPerms (including expired temporary groups)
        luckPermsBridge.auditAllLinkedUsers();

        JsonObject res = new JsonObject();
        res.addProperty("onlineCount", proxy.getPlayerCount());
        db.completeBotRequest(req.id(), "COMPLETED", res);
    }

    private void handleUnlinkFromDiscord(DatabaseManager.BotRequestRow req) throws SQLException {
        String mcUuidStr = getString(req.payload(), "mcUuid");
        if (mcUuidStr != null) {
            UUID uuid = UUID.fromString(mcUuidStr);
            db.markUnlinkedInCache(uuid);
            proxy.getPlayer(uuid).ifPresent(p -> p.sendMessage(config.message("unlinkFromDiscordNotify")));
        }
        db.completeBotRequest(req.id(), "COMPLETED", new JsonObject());
    }

    private static String getString(JsonObject obj, String key) {
        if (obj == null || !obj.has(key) || obj.get(key).isJsonNull()) {
            return null;
        }
        return obj.get(key).getAsString();
    }

    private static void sleepQuietly(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }
}
