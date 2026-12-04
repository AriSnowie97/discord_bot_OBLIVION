package ua.oblivion.link.database;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import org.slf4j.Logger;
import ua.oblivion.link.config.PluginConfig;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Properties;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

public final class DatabaseManager {

    public static final String CHANNEL_MC_TO_BOT = "oblivion_mc_to_bot";
    public static final String CHANNEL_BOT_TO_MC = "oblivion_bot_to_mc";

    private static final Gson GSON = new Gson();

    private final PluginConfig config;
    private final Logger logger;
    private final HikariDataSource dataSource;
    private final Set<UUID> linkedUuidCache = ConcurrentHashMap.newKeySet();

    public record LinkedAccountRow(String discordId, UUID mcUuid, String mcName) {}

    public record BotRequestRow(long id, String requestType, JsonObject payload) {}

    public enum LinkStatus {
        SUCCESS,
        INVALID_OR_EXPIRED,
        MC_ALREADY_LINKED,
        DISCORD_ALREADY_LINKED
    }

    public record LinkCodeResult(LinkStatus status, String discordId) {}

    public record ForceLinkResult(boolean success, String errorCode, String message) {}

    public DatabaseManager(PluginConfig config, Logger logger) throws SQLException {
        this.config = config;
        this.logger = logger;

        try {
            Class.forName("org.postgresql.Driver");
        } catch (ClassNotFoundException e) {
            throw new SQLException("PostgreSQL JDBC driver not found in classpath", e);
        }

        HikariConfig hc = new HikariConfig();
        hc.setPoolName("OblivionLink-PG");
        hc.setDriverClassName("org.postgresql.Driver");
        hc.setJdbcUrl(config.getJdbcUrl());
        hc.setUsername(config.getDbUser());
        hc.setPassword(config.getDbPassword());
        hc.setMaximumPoolSize(config.getDbPoolSize());
        hc.setMinimumIdle(2);
        hc.setConnectionTimeout(10_000L);
        hc.setIdleTimeout(300_000L);
        hc.setMaxLifetime(1_800_000L);
        hc.setKeepaliveTime(60_000L);
        hc.addDataSourceProperty("tcpKeepAlive", "true");

        this.dataSource = new HikariDataSource(hc);
        initSchema();
        reloadLinkedCache();
    }

    public Connection openRawListenConnection() throws SQLException {
        Properties props = new Properties();
        props.setProperty("user", config.getDbUser());
        props.setProperty("password", config.getDbPassword());
        props.setProperty("tcpKeepAlive", "true");
        props.setProperty("connectTimeout", "10");
        return DriverManager.getConnection(config.getJdbcUrl(), props);
    }

    private void initSchema() throws SQLException {
        String[] statements = new String[]{
                """
                CREATE TABLE IF NOT EXISTS linked_accounts (
                    discord_id  VARCHAR(32) PRIMARY KEY,
                    mc_uuid     UUID NOT NULL UNIQUE,
                    mc_name     VARCHAR(32) NOT NULL,
                    linked_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    linked_by   VARCHAR(64) NOT NULL DEFAULT 'self'
                )
                """,
                "CREATE INDEX IF NOT EXISTS idx_linked_accounts_mc_name_lower ON linked_accounts (LOWER(mc_name))",
                """
                CREATE TABLE IF NOT EXISTS link_codes (
                    code        VARCHAR(16) PRIMARY KEY,
                    discord_id  VARCHAR(32) NOT NULL,
                    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    expires_at  TIMESTAMPTZ NOT NULL,
                    used_at     TIMESTAMPTZ
                )
                """,
                "CREATE INDEX IF NOT EXISTS idx_link_codes_discord_id ON link_codes (discord_id)",
                "CREATE INDEX IF NOT EXISTS idx_link_codes_expires_at ON link_codes (expires_at)",
                """
                CREATE TABLE IF NOT EXISTS player_groups (
                    mc_uuid       UUID PRIMARY KEY,
                    mc_name       VARCHAR(32) NOT NULL,
                    primary_group VARCHAR(64) NOT NULL DEFAULT 'default',
                    groups_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
                    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
                """,
                """
                CREATE TABLE IF NOT EXISTS online_players (
                    mc_uuid        UUID PRIMARY KEY,
                    mc_name        VARCHAR(32) NOT NULL,
                    current_server VARCHAR(64) NOT NULL,
                    joined_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
                """,
                "CREATE INDEX IF NOT EXISTS idx_online_players_server ON online_players (LOWER(current_server))",
                """
                CREATE TABLE IF NOT EXISTS sync_events (
                    id           BIGSERIAL PRIMARY KEY,
                    event_type   VARCHAR(64) NOT NULL,
                    mc_uuid      UUID,
                    discord_id   VARCHAR(32),
                    payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
                    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    processed_at TIMESTAMPTZ
                )
                """,
                "CREATE INDEX IF NOT EXISTS idx_sync_events_unprocessed ON sync_events (id) WHERE processed_at IS NULL",
                """
                CREATE TABLE IF NOT EXISTS bot_requests (
                    id           BIGSERIAL PRIMARY KEY,
                    request_type VARCHAR(64) NOT NULL,
                    payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
                    status       VARCHAR(32) NOT NULL DEFAULT 'PENDING',
                    result       JSONB,
                    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    processed_at TIMESTAMPTZ
                )
                """,
                "CREATE INDEX IF NOT EXISTS idx_bot_requests_pending ON bot_requests (id) WHERE status = 'PENDING'",
                """
                CREATE TABLE IF NOT EXISTS plugin_heartbeat (
                    plugin_id     VARCHAR(64) PRIMARY KEY,
                    online_count  INTEGER NOT NULL DEFAULT 0,
                    proxy_started TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    last_seen     TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
                """
        };

        try (Connection conn = dataSource.getConnection(); Statement st = conn.createStatement()) {
            for (String sql : statements) {
                st.execute(sql);
            }
        }
    }

    public void reloadLinkedCache() {
        try (Connection conn = dataSource.getConnection();
             PreparedStatement ps = conn.prepareStatement("SELECT mc_uuid FROM linked_accounts");
             ResultSet rs = ps.executeQuery()) {
            Set<UUID> fresh = ConcurrentHashMap.newKeySet();
            while (rs.next()) {
                fresh.add(rs.getObject(1, UUID.class));
            }
            linkedUuidCache.clear();
            linkedUuidCache.addAll(fresh);
        } catch (SQLException e) {
            logger.warn("Failed to refresh linked UUID cache: {}", e.getMessage());
        }
    }

    public boolean isLinkedCached(UUID mcUuid) {
        return linkedUuidCache.contains(mcUuid);
    }

    public void markUnlinkedInCache(UUID mcUuid) {
        if (mcUuid != null) {
            linkedUuidCache.remove(mcUuid);
        }
    }

    public LinkCodeResult verifyAndConsumeLinkCode(String code, UUID mcUuid, String mcName) throws SQLException {
        try (Connection conn = dataSource.getConnection()) {
            conn.setAutoCommit(false);
            try {
                // 1. Check if MC UUID is already linked
                try (PreparedStatement checkMc = conn.prepareStatement(
                        "SELECT discord_id FROM linked_accounts WHERE mc_uuid = ?")) {
                    checkMc.setObject(1, mcUuid);
                    try (ResultSet rs = checkMc.executeQuery()) {
                        if (rs.next()) {
                            conn.rollback();
                            return new LinkCodeResult(LinkStatus.MC_ALREADY_LINKED, rs.getString(1));
                        }
                    }
                }

                // 2. Lock and validate code
                String discordId;
                try (PreparedStatement selectCode = conn.prepareStatement(
                        "SELECT discord_id FROM link_codes WHERE code = ? AND used_at IS NULL AND expires_at > NOW() FOR UPDATE")) {
                    selectCode.setString(1, code);
                    try (ResultSet rs = selectCode.executeQuery()) {
                        if (!rs.next()) {
                            conn.rollback();
                            return new LinkCodeResult(LinkStatus.INVALID_OR_EXPIRED, null);
                        }
                        discordId = rs.getString(1);
                    }
                }

                // 3. Check if Discord ID is already linked to another MC account
                try (PreparedStatement checkDs = conn.prepareStatement(
                        "SELECT mc_uuid FROM linked_accounts WHERE discord_id = ?")) {
                    checkDs.setString(1, discordId);
                    try (ResultSet rs = checkDs.executeQuery()) {
                        if (rs.next()) {
                            conn.rollback();
                            return new LinkCodeResult(LinkStatus.DISCORD_ALREADY_LINKED, discordId);
                        }
                    }
                }

                // 4. Mark code used & insert linked account
                try (PreparedStatement markUsed = conn.prepareStatement(
                        "UPDATE link_codes SET used_at = NOW() WHERE code = ?")) {
                    markUsed.setString(1, code);
                    markUsed.executeUpdate();
                }

                try (PreparedStatement insertLink = conn.prepareStatement(
                        "INSERT INTO linked_accounts (discord_id, mc_uuid, mc_name, linked_at, linked_by) VALUES (?, ?, ?, NOW(), 'self')")) {
                    insertLink.setString(1, discordId);
                    insertLink.setObject(2, mcUuid);
                    insertLink.setString(3, mcName);
                    insertLink.executeUpdate();
                }

                conn.commit();
                linkedUuidCache.add(mcUuid);
                return new LinkCodeResult(LinkStatus.SUCCESS, discordId);
            } catch (SQLException e) {
                conn.rollback();
                throw e;
            } finally {
                conn.setAutoCommit(true);
            }
        }
    }

    public ForceLinkResult forceLink(
            String discordId,
            UUID mcUuid,
            String mcName,
            String adminDiscordId,
            boolean overwrite
    ) throws SQLException {
        try (Connection conn = dataSource.getConnection()) {
            conn.setAutoCommit(false);
            try {
                if (overwrite) {
                    try (PreparedStatement del = conn.prepareStatement(
                            "DELETE FROM linked_accounts WHERE discord_id = ? OR mc_uuid = ?")) {
                        del.setString(1, discordId);
                        del.setObject(2, mcUuid);
                        del.executeUpdate();
                    }
                } else {
                    try (PreparedStatement checkDs = conn.prepareStatement(
                            "SELECT mc_name FROM linked_accounts WHERE discord_id = ?")) {
                        checkDs.setString(1, discordId);
                        try (ResultSet rs = checkDs.executeQuery()) {
                            if (rs.next()) {
                                conn.rollback();
                                return new ForceLinkResult(false, "DISCORD_ALREADY_LINKED",
                                        "Цей Discord уже прив'язано до " + rs.getString(1) + " (використайте overwrite: true).");
                            }
                        }
                    }
                    try (PreparedStatement checkMc = conn.prepareStatement(
                            "SELECT discord_id FROM linked_accounts WHERE mc_uuid = ?")) {
                        checkMc.setObject(1, mcUuid);
                        try (ResultSet rs = checkMc.executeQuery()) {
                            if (rs.next()) {
                                conn.rollback();
                                return new ForceLinkResult(false, "MC_ALREADY_LINKED",
                                        "Гравець " + mcName + " уже прив'язаний до <@" + rs.getString(1) + "> (використайте overwrite: true).");
                            }
                        }
                    }
                }

                try (PreparedStatement insert = conn.prepareStatement(
                        "INSERT INTO linked_accounts (discord_id, mc_uuid, mc_name, linked_at, linked_by) VALUES (?, ?, ?, NOW(), ?)")) {
                    insert.setString(1, discordId);
                    insert.setObject(2, mcUuid);
                    insert.setString(3, mcName);
                    insert.setString(4, "admin:" + adminDiscordId);
                    insert.executeUpdate();
                }

                conn.commit();
                linkedUuidCache.add(mcUuid);
                return new ForceLinkResult(true, null, null);
            } catch (SQLException e) {
                conn.rollback();
                throw e;
            } finally {
                conn.setAutoCommit(true);
            }
        }
    }

    public Optional<String> unlinkByMcUuid(UUID mcUuid) throws SQLException {
        try (Connection conn = dataSource.getConnection();
             PreparedStatement ps = conn.prepareStatement(
                     "DELETE FROM linked_accounts WHERE mc_uuid = ? RETURNING discord_id")) {
            ps.setObject(1, mcUuid);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) {
                    linkedUuidCache.remove(mcUuid);
                    return Optional.of(rs.getString(1));
                }
                return Optional.empty();
            }
        }
    }

    public Optional<String> findDiscordIdByMcUuid(UUID mcUuid) throws SQLException {
        try (Connection conn = dataSource.getConnection();
             PreparedStatement ps = conn.prepareStatement(
                     "SELECT discord_id FROM linked_accounts WHERE mc_uuid = ?")) {
            ps.setObject(1, mcUuid);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) {
                    linkedUuidCache.add(mcUuid);
                    return Optional.of(rs.getString(1));
                }
                linkedUuidCache.remove(mcUuid);
                return Optional.empty();
            }
        }
    }

    public List<LinkedAccountRow> findAllLinkedAccounts() throws SQLException {
        List<LinkedAccountRow> list = new ArrayList<>();
        try (Connection conn = dataSource.getConnection();
             PreparedStatement ps = conn.prepareStatement(
                     "SELECT discord_id, mc_uuid, mc_name FROM linked_accounts");
             ResultSet rs = ps.executeQuery()) {
            while (rs.next()) {
                UUID uuid = rs.getObject(2, UUID.class);
                linkedUuidCache.add(uuid);
                list.add(new LinkedAccountRow(rs.getString(1), uuid, rs.getString(3)));
            }
        }
        return list;
    }

    /**
     * Upserts player_groups and returns true if primary_group, groups_json, or mc_name changed.
     */
    public boolean upsertPlayerGroupsIfChanged(
            UUID mcUuid,
            String mcName,
            String primaryGroup,
            String groupsJson
    ) throws SQLException {
        try (Connection conn = dataSource.getConnection()) {
            String prevName = null;
            String prevPrimary = null;
            String prevGroups = null;

            try (PreparedStatement sel = conn.prepareStatement(
                    "SELECT mc_name, primary_group, groups_json::text FROM player_groups WHERE mc_uuid = ?")) {
                sel.setObject(1, mcUuid);
                try (ResultSet rs = sel.executeQuery()) {
                    if (rs.next()) {
                        prevName = rs.getString(1);
                        prevPrimary = rs.getString(2);
                        prevGroups = rs.getString(3);
                    }
                }
            }

            try (PreparedStatement upsert = conn.prepareStatement(
                    """
                    INSERT INTO player_groups (mc_uuid, mc_name, primary_group, groups_json, updated_at)
                    VALUES (?, ?, ?, ?::jsonb, NOW())
                    ON CONFLICT (mc_uuid) DO UPDATE SET
                        mc_name = EXCLUDED.mc_name,
                        primary_group = EXCLUDED.primary_group,
                        groups_json = EXCLUDED.groups_json,
                        updated_at = NOW()
                    """)) {
                upsert.setObject(1, mcUuid);
                upsert.setString(2, mcName);
                upsert.setString(3, primaryGroup);
                upsert.setString(4, groupsJson);
                upsert.executeUpdate();
            }

            // Also keep mc_name fresh in linked_accounts if player changed Minecraft username
            if (prevName != null && !prevName.equals(mcName)) {
                try (PreparedStatement updLinked = conn.prepareStatement(
                        "UPDATE linked_accounts SET mc_name = ? WHERE mc_uuid = ?")) {
                    updLinked.setString(1, mcName);
                    updLinked.setObject(2, mcUuid);
                    updLinked.executeUpdate();
                }
            }

            // Compare canonical JSON structures using Gson
            boolean groupsChanged = prevGroups == null
                    || !Objects.equals(GSON.fromJson(prevGroups, Object.class), GSON.fromJson(groupsJson, Object.class));
            return prevName == null || !prevName.equals(mcName) || !Objects.equals(prevPrimary, primaryGroup) || groupsChanged;
        }
    }

    public void upsertOnlinePlayer(UUID mcUuid, String mcName, String serverName) throws SQLException {
        try (Connection conn = dataSource.getConnection();
             PreparedStatement ps = conn.prepareStatement(
                     """
                     INSERT INTO online_players (mc_uuid, mc_name, current_server, joined_at, updated_at)
                     VALUES (?, ?, ?, NOW(), NOW())
                     ON CONFLICT (mc_uuid) DO UPDATE SET
                         mc_name = EXCLUDED.mc_name,
                         current_server = EXCLUDED.current_server,
                         updated_at = NOW()
                     """)) {
            ps.setObject(1, mcUuid);
            ps.setString(2, mcName);
            ps.setString(3, serverName);
            ps.executeUpdate();
        }
    }

    public void removeOnlinePlayer(UUID mcUuid) throws SQLException {
        try (Connection conn = dataSource.getConnection();
             PreparedStatement ps = conn.prepareStatement("DELETE FROM online_players WHERE mc_uuid = ?")) {
            ps.setObject(1, mcUuid);
            ps.executeUpdate();
        }
    }

    public void clearAllOnlinePlayers() throws SQLException {
        try (Connection conn = dataSource.getConnection(); Statement st = conn.createStatement()) {
            st.executeUpdate("DELETE FROM online_players");
        }
    }

    public void emitSyncEvent(String eventType, UUID mcUuid, String discordId, JsonObject payload) {
        String json = payload != null ? GSON.toJson(payload) : "{}";
        try (Connection conn = dataSource.getConnection()) {
            long eventId;
            try (PreparedStatement insert = conn.prepareStatement(
                    """
                    INSERT INTO sync_events (event_type, mc_uuid, discord_id, payload)
                    VALUES (?, ?, ?, ?::jsonb)
                    RETURNING id
                    """)) {
                insert.setString(1, eventType);
                insert.setObject(2, mcUuid);
                insert.setString(3, discordId);
                insert.setString(4, json);
                try (ResultSet rs = insert.executeQuery()) {
                    rs.next();
                    eventId = rs.getLong(1);
                }
            }

            try (PreparedStatement notify = conn.prepareStatement("SELECT pg_notify(?, ?)")) {
                notify.setString(1, CHANNEL_MC_TO_BOT);
                notify.setString(2, String.valueOf(eventId));
                notify.execute();
            }
        } catch (SQLException e) {
            logger.error("Failed to emit sync event {}: {}", eventType, e.getMessage());
        }
    }

    public List<BotRequestRow> fetchPendingBotRequests() throws SQLException {
        List<BotRequestRow> list = new ArrayList<>();
        try (Connection conn = dataSource.getConnection();
             PreparedStatement ps = conn.prepareStatement(
                     """
                     SELECT id, request_type, payload::text
                     FROM bot_requests
                     WHERE status = 'PENDING'
                     ORDER BY id ASC
                     LIMIT 50
                     """);
             ResultSet rs = ps.executeQuery()) {
            while (rs.next()) {
                long id = rs.getLong(1);
                String type = rs.getString(2);
                String payloadStr = rs.getString(3);
                JsonObject obj = payloadStr != null ? GSON.fromJson(payloadStr, JsonObject.class) : new JsonObject();
                list.add(new BotRequestRow(id, type, obj != null ? obj : new JsonObject()));
            }
        }
        return list;
    }

    public void completeBotRequest(long id, String status, JsonObject result) throws SQLException {
        String json = result != null ? GSON.toJson(result) : "{}";
        try (Connection conn = dataSource.getConnection();
             PreparedStatement ps = conn.prepareStatement(
                     """
                     UPDATE bot_requests
                     SET status = ?, result = ?::jsonb, processed_at = NOW()
                     WHERE id = ?
                     """)) {
            ps.setString(1, status);
            ps.setString(2, json);
            ps.setLong(3, id);
            ps.executeUpdate();
        }
    }

    public void updateHeartbeat(String pluginId, int onlineCount, Instant proxyStarted) {
        try (Connection conn = dataSource.getConnection();
             PreparedStatement ps = conn.prepareStatement(
                     """
                     INSERT INTO plugin_heartbeat (plugin_id, online_count, proxy_started, last_seen)
                     VALUES (?, ?, ?, NOW())
                     ON CONFLICT (plugin_id) DO UPDATE SET
                         online_count = EXCLUDED.online_count,
                         proxy_started = EXCLUDED.proxy_started,
                         last_seen = NOW()
                     """)) {
            ps.setString(1, pluginId);
            ps.setInt(2, onlineCount);
            ps.setTimestamp(3, Timestamp.from(proxyStarted));
            ps.executeUpdate();
        } catch (SQLException e) {
            logger.warn("Failed to update plugin heartbeat: {}", e.getMessage());
        }
    }

    public void close() {
        if (!dataSource.isClosed()) {
            dataSource.close();
        }
    }
}
