package ua.oblivion.link.commands;

import com.google.gson.JsonObject;
import com.velocitypowered.api.command.SimpleCommand;
import com.velocitypowered.api.proxy.Player;
import org.slf4j.Logger;
import ua.oblivion.link.config.PluginConfig;
import ua.oblivion.link.database.DatabaseManager;
import ua.oblivion.link.luckperms.LuckPermsBridge;

import java.sql.SQLException;
import java.util.List;
import java.util.concurrent.CompletableFuture;

public final class LinkCommand implements SimpleCommand {

    private final PluginConfig config;
    private final DatabaseManager db;
    private final LuckPermsBridge luckPermsBridge;
    private final Logger logger;

    public LinkCommand(
            PluginConfig config,
            DatabaseManager db,
            LuckPermsBridge luckPermsBridge,
            Logger logger
    ) {
        this.config = config;
        this.db = db;
        this.luckPermsBridge = luckPermsBridge;
        this.logger = logger;
    }

    @Override
    public void execute(Invocation invocation) {
        if (!(invocation.source() instanceof Player player)) {
            invocation.source().sendMessage(config.message("onlyPlayers"));
            return;
        }

        String[] args = invocation.arguments();
        if (args.length != 1 || args[0].isBlank()) {
            player.sendMessage(config.message("linkUsage"));
            return;
        }

        String code = args[0].trim();
        if (!code.matches("\\d{4,12}")) {
            player.sendMessage(config.message("linkInvalidCode"));
            return;
        }

        CompletableFuture.runAsync(() -> {
            try {
                DatabaseManager.LinkCodeResult result = db.verifyAndConsumeLinkCode(
                        code,
                        player.getUniqueId(),
                        player.getUsername()
                );

                switch (result.status()) {
                    case MC_ALREADY_LINKED -> player.sendMessage(config.message("linkMcAlreadyLinked"));
                    case DISCORD_ALREADY_LINKED -> player.sendMessage(config.message("linkDiscordAlreadyLinked"));
                    case INVALID_OR_EXPIRED -> player.sendMessage(config.message("linkInvalidCode"));
                    case SUCCESS -> {
                        // Sync current LuckPerms groups and current server immediately
                        luckPermsBridge.syncByUuidAsync(player.getUniqueId(), player.getUsername(), false).join();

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

                        JsonObject payload = new JsonObject();
                        payload.addProperty("mcName", player.getUsername());
                        payload.addProperty("mcUuid", player.getUniqueId().toString());
                        player.getCurrentServer().ifPresent(srv ->
                                payload.addProperty("server", srv.getServerInfo().getName())
                        );

                        db.emitSyncEvent("LINK_COMPLETED", player.getUniqueId(), result.discordId(), payload);
                        player.sendMessage(config.message("linkSuccess"));
                    }
                }
            } catch (Exception e) {
                logger.error("Failed to execute /link for {}: {}", player.getUsername(), e.getMessage());
                player.sendMessage(config.message("internalError"));
            }
        });
    }

    @Override
    public List<String> suggest(Invocation invocation) {
        if (invocation.arguments().length <= 1) {
            return List.of("<код>");
        }
        return List.of();
    }
}
