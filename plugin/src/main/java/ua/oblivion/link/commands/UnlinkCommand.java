package ua.oblivion.link.commands;

import com.google.gson.JsonObject;
import com.velocitypowered.api.command.SimpleCommand;
import com.velocitypowered.api.proxy.Player;
import org.slf4j.Logger;
import ua.oblivion.link.config.PluginConfig;
import ua.oblivion.link.database.DatabaseManager;

import java.util.Optional;
import java.util.concurrent.CompletableFuture;

public final class UnlinkCommand implements SimpleCommand {

    private final PluginConfig config;
    private final DatabaseManager db;
    private final Logger logger;

    public UnlinkCommand(PluginConfig config, DatabaseManager db, Logger logger) {
        this.config = config;
        this.db = db;
        this.logger = logger;
    }

    @Override
    public void execute(Invocation invocation) {
        if (!(invocation.source() instanceof Player player)) {
            invocation.source().sendMessage(config.message("onlyPlayers"));
            return;
        }

        CompletableFuture.runAsync(() -> {
            try {
                Optional<String> discordIdOpt = db.unlinkByMcUuid(player.getUniqueId());
                if (discordIdOpt.isEmpty()) {
                    player.sendMessage(config.message("unlinkNotLinked"));
                    return;
                }

                JsonObject payload = new JsonObject();
                payload.addProperty("mcName", player.getUsername());
                payload.addProperty("mcUuid", player.getUniqueId().toString());
                db.emitSyncEvent("UNLINK_FROM_MC", player.getUniqueId(), discordIdOpt.get(), payload);

                player.sendMessage(config.message("unlinkSuccess"));
            } catch (Exception e) {
                logger.error("Failed to execute /unlink for {}: {}", player.getUsername(), e.getMessage());
                player.sendMessage(config.message("internalError"));
            }
        });
    }
}
