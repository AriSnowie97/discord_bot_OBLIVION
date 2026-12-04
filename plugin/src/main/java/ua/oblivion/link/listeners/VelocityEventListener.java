package ua.oblivion.link.listeners;

import com.google.gson.JsonObject;
import com.velocitypowered.api.event.Subscribe;
import com.velocitypowered.api.event.connection.DisconnectEvent;
import com.velocitypowered.api.event.connection.PostLoginEvent;
import com.velocitypowered.api.event.player.ServerConnectedEvent;
import com.velocitypowered.api.proxy.Player;
import org.slf4j.Logger;
import ua.oblivion.link.database.DatabaseManager;
import ua.oblivion.link.luckperms.LuckPermsBridge;

import java.sql.SQLException;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

public final class VelocityEventListener {

    private final DatabaseManager db;
    private final LuckPermsBridge luckPermsBridge;
    private final Logger logger;

    public VelocityEventListener(DatabaseManager db, LuckPermsBridge luckPermsBridge, Logger logger) {
        this.db = db;
        this.luckPermsBridge = luckPermsBridge;
        this.logger = logger;
    }

    @Subscribe
    public void onPostLogin(PostLoginEvent event) {
        Player player = event.getPlayer();
        UUID uuid = player.getUniqueId();
        String name = player.getUsername();

        // Refresh LuckPerms groups asynchronously on login so Discord roles stay up to date
        CompletableFuture.runAsync(() -> {
            try {
                Optional<String> discordIdOpt = db.findDiscordIdByMcUuid(uuid);
                if (discordIdOpt.isPresent()) {
                    luckPermsBridge.syncByUuidAsync(uuid, name, true).join();
                }
            } catch (Exception e) {
                logger.warn("Error refreshing groups on login for {}: {}", name, e.getMessage());
            }
        });
    }

    @Subscribe
    public void onServerConnected(ServerConnectedEvent event) {
        Player player = event.getPlayer();
        UUID uuid = player.getUniqueId();
        String name = player.getUsername();
        String serverName = event.getServer().getServerInfo().getName();
        boolean isInitialJoin = event.getPreviousServer().isEmpty();

        CompletableFuture.runAsync(() -> {
            try {
                db.upsertOnlinePlayer(uuid, name, serverName);
                Optional<String> discordIdOpt = db.findDiscordIdByMcUuid(uuid);

                JsonObject payload = new JsonObject();
                payload.addProperty("mcName", name);
                payload.addProperty("server", serverName);

                String eventType = isInitialJoin ? "PLAYER_JOIN" : "PLAYER_SWITCH";
                db.emitSyncEvent(eventType, uuid, discordIdOpt.orElse(null), payload);
            } catch (SQLException e) {
                logger.error("Failed to handle ServerConnectedEvent for {}: {}", name, e.getMessage());
            }
        });
    }

    @Subscribe
    public void onDisconnect(DisconnectEvent event) {
        // Ignore disconnects before login actually completed (e.g. failed handshake/auth)
        if (event.getLoginStatus() != DisconnectEvent.LoginStatus.SUCCESSFUL_LOGIN) {
            return;
        }

        Player player = event.getPlayer();
        UUID uuid = player.getUniqueId();
        String name = player.getUsername();

        CompletableFuture.runAsync(() -> {
            try {
                db.removeOnlinePlayer(uuid);
                Optional<String> discordIdOpt = db.findDiscordIdByMcUuid(uuid);

                JsonObject payload = new JsonObject();
                payload.addProperty("mcName", name);
                db.emitSyncEvent("PLAYER_QUIT", uuid, discordIdOpt.orElse(null), payload);
            } catch (SQLException e) {
                logger.error("Failed to handle DisconnectEvent for {}: {}", name, e.getMessage());
            }
        });
    }
}
