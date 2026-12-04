package ua.oblivion.link.config;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.MiniMessage;
import org.slf4j.Logger;
import org.yaml.snakeyaml.Yaml;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

public final class PluginConfig {

    private static final MiniMessage MINI_MESSAGE = MiniMessage.miniMessage();

    private final String pluginId;
    private final String dbHost;
    private final int dbPort;
    private final String dbName;
    private final String dbUser;
    private final String dbPassword;
    private final boolean dbSsl;
    private final int dbPoolSize;
    private final int periodicGroupSyncSeconds;
    private final int heartbeatSeconds;
    private final Map<String, String> messages;

    private PluginConfig(
            String pluginId,
            String dbHost,
            int dbPort,
            String dbName,
            String dbUser,
            String dbPassword,
            boolean dbSsl,
            int dbPoolSize,
            int periodicGroupSyncSeconds,
            int heartbeatSeconds,
            Map<String, String> messages
    ) {
        this.pluginId = pluginId;
        this.dbHost = dbHost;
        this.dbPort = dbPort;
        this.dbName = dbName;
        this.dbUser = dbUser;
        this.dbPassword = dbPassword;
        this.dbSsl = dbSsl;
        this.dbPoolSize = dbPoolSize;
        this.periodicGroupSyncSeconds = periodicGroupSyncSeconds;
        this.heartbeatSeconds = heartbeatSeconds;
        this.messages = messages;
    }

    @SuppressWarnings("unchecked")
    public static PluginConfig load(Path dataDirectory, Logger logger) throws IOException {
        Files.createDirectories(dataDirectory);
        Path configFile = dataDirectory.resolve("config.yml");

        if (Files.notExists(configFile)) {
            try (InputStream in = PluginConfig.class.getClassLoader().getResourceAsStream("config.yml")) {
                if (in == null) {
                    throw new IOException("Default config.yml not found in plugin resources");
                }
                Files.copy(in, configFile);
                logger.info("Created default configuration file at {}", configFile);
            }
        }

        Yaml yaml = new Yaml();
        Map<String, Object> root;
        try (InputStream in = Files.newInputStream(configFile)) {
            Object loaded = yaml.load(in);
            root = loaded instanceof Map ? (Map<String, Object>) loaded : Collections.emptyMap();
        }

        Map<String, Object> db = getMap(root, "database");
        Map<String, Object> msgRaw = getMap(root, "messages");
        Map<String, String> messages = new HashMap<>();
        for (Map.Entry<String, Object> e : msgRaw.entrySet()) {
            if (e.getValue() != null) {
                messages.put(e.getKey(), String.valueOf(e.getValue()));
            }
        }

        return new PluginConfig(
                getString(root, "pluginId", "velocity-main"),
                getString(db, "host", "127.0.0.1"),
                getInt(db, "port", 5432),
                getString(db, "name", "oblivion_bot"),
                getString(db, "user", "oblivion_bot"),
                getString(db, "password", ""),
                getBoolean(db, "ssl", false),
                Math.max(2, getInt(db, "poolSize", 6)),
                Math.max(60, getInt(root, "periodicGroupSyncSeconds", 600)),
                Math.max(10, getInt(root, "heartbeatSeconds", 30)),
                messages
        );
    }

    public String getPluginId() {
        return pluginId;
    }

    public String getDbHost() {
        return dbHost;
    }

    public int getDbPort() {
        return dbPort;
    }

    public String getDbName() {
        return dbName;
    }

    public String getDbUser() {
        return dbUser;
    }

    public String getDbPassword() {
        return dbPassword;
    }

    public boolean isDbSsl() {
        return dbSsl;
    }

    public int getDbPoolSize() {
        return dbPoolSize;
    }

    public int getPeriodicGroupSyncSeconds() {
        return periodicGroupSyncSeconds;
    }

    public int getHeartbeatSeconds() {
        return heartbeatSeconds;
    }

    public Component message(String key) {
        String prefix = messages.getOrDefault("prefix", "<gold>OBLIVION » </gold>");
        String body = messages.getOrDefault(key, key);
        return MINI_MESSAGE.deserialize(prefix + body);
    }

    public String getJdbcUrl() {
        StringBuilder sb = new StringBuilder();
        sb.append("jdbc:postgresql://")
                .append(dbHost)
                .append(':')
                .append(dbPort)
                .append('/')
                .append(dbName)
                .append("?ApplicationName=OblivionLink");
        if (dbSsl) {
            sb.append("&sslmode=require");
        }
        return sb.toString();
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> getMap(Map<String, Object> parent, String key) {
        Object val = parent.get(key);
        return val instanceof Map ? (Map<String, Object>) val : Collections.emptyMap();
    }

    private static String getString(Map<String, Object> map, String key, String def) {
        Object val = map.get(key);
        return val != null ? String.valueOf(val).trim() : def;
    }

    private static int getInt(Map<String, Object> map, String key, int def) {
        Object val = map.get(key);
        if (val instanceof Number n) {
            return n.intValue();
        }
        if (val instanceof String s) {
            try {
                return Integer.parseInt(s.trim());
            } catch (NumberFormatException ignored) {
                return def;
            }
        }
        return def;
    }

    private static boolean getBoolean(Map<String, Object> map, String key, boolean def) {
        Object val = map.get(key);
        if (val instanceof Boolean b) {
            return b;
        }
        if (val instanceof String s) {
            return Boolean.parseBoolean(s.trim());
        }
        return def;
    }
}
