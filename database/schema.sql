-- ============================================================================
-- OBLIVION Discord Bot + OblivionLink Velocity Plugin
-- PostgreSQL Schema (PostgreSQL 14+)
-- Both the Discord bot and the Velocity plugin ensure these tables exist on
-- startup (idempotent DDL), and this file serves as the authoritative schema.
-- ============================================================================

-- 1. Account links (1 Discord <-> 1 Minecraft account)
CREATE TABLE IF NOT EXISTS linked_accounts (
    discord_id  VARCHAR(32) PRIMARY KEY,
    mc_uuid     UUID NOT NULL UNIQUE,
    mc_name     VARCHAR(32) NOT NULL,
    linked_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    linked_by   VARCHAR(64) NOT NULL DEFAULT 'self'
);

CREATE INDEX IF NOT EXISTS idx_linked_accounts_mc_name_lower
    ON linked_accounts (LOWER(mc_name));

-- 2. One-time 6-digit link codes (TTL 5 minutes)
CREATE TABLE IF NOT EXISTS link_codes (
    code        VARCHAR(16) PRIMARY KEY,
    discord_id  VARCHAR(32) NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at  TIMESTAMPTZ NOT NULL,
    used_at     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_link_codes_discord_id
    ON link_codes (discord_id);

CREATE INDEX IF NOT EXISTS idx_link_codes_expires_at
    ON link_codes (expires_at);

-- 3. Snapshot of LuckPerms groups per Minecraft player
-- groups_json format: [{"name": "vip", "weight": 50}, {"name": "default", "weight": 1}]
CREATE TABLE IF NOT EXISTS player_groups (
    mc_uuid       UUID PRIMARY KEY,
    mc_name       VARCHAR(32) NOT NULL,
    primary_group VARCHAR(64) NOT NULL DEFAULT 'default',
    groups_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Currently online players across the Velocity proxy network
CREATE TABLE IF NOT EXISTS online_players (
    mc_uuid        UUID PRIMARY KEY,
    mc_name        VARCHAR(32) NOT NULL,
    current_server VARCHAR(64) NOT NULL,
    joined_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_players_server
    ON online_players (LOWER(current_server));

-- 5. Event queue: Velocity Plugin -> Discord Bot (paired with NOTIFY oblivion_mc_to_bot)
CREATE TABLE IF NOT EXISTS sync_events (
    id           BIGSERIAL PRIMARY KEY,
    event_type   VARCHAR(64) NOT NULL,
    mc_uuid      UUID,
    discord_id   VARCHAR(32),
    payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_sync_events_unprocessed
    ON sync_events (id)
    WHERE processed_at IS NULL;

-- 6. Request queue: Discord Bot -> Velocity Plugin (paired with NOTIFY oblivion_bot_to_mc)
CREATE TABLE IF NOT EXISTS bot_requests (
    id           BIGSERIAL PRIMARY KEY,
    request_type VARCHAR(64) NOT NULL,
    payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
    status       VARCHAR(32) NOT NULL DEFAULT 'PENDING', -- PENDING, COMPLETED, FAILED
    result       JSONB,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_bot_requests_pending
    ON bot_requests (id)
    WHERE status = 'PENDING';

-- 7. Plugin heartbeat for connectivity monitoring
CREATE TABLE IF NOT EXISTS plugin_heartbeat (
    plugin_id     VARCHAR(64) PRIMARY KEY,
    online_count  INTEGER NOT NULL DEFAULT 0,
    proxy_started TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Support tickets
CREATE TABLE IF NOT EXISTS tickets (
    id                   BIGSERIAL PRIMARY KEY,
    ticket_number        INTEGER NOT NULL UNIQUE,
    guild_id             VARCHAR(32) NOT NULL,
    channel_id           VARCHAR(32) NOT NULL UNIQUE,
    author_discord_id    VARCHAR(32) NOT NULL,
    author_mc_uuid       UUID,
    author_mc_name       VARCHAR(32),
    status               VARCHAR(16) NOT NULL DEFAULT 'OPEN', -- OPEN, CLOSING, CLOSED
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at            TIMESTAMPTZ,
    closed_by_discord_id VARCHAR(32)
);

CREATE SEQUENCE IF NOT EXISTS ticket_number_seq START 1;

CREATE INDEX IF NOT EXISTS idx_tickets_author_open
    ON tickets (guild_id, author_discord_id)
    WHERE status = 'OPEN';

-- 9. Moderation / Anti-spam infractions (used for escalating timeout durations & audit)
CREATE TABLE IF NOT EXISTS moderation_infractions (
    id              BIGSERIAL PRIMARY KEY,
    guild_id        VARCHAR(32) NOT NULL,
    user_discord_id VARCHAR(32) NOT NULL,
    moderator_id    VARCHAR(32),
    infraction_type VARCHAR(32) NOT NULL, -- ANTISPAM, MUTE, UNMUTE, PURGE
    rule_name       VARCHAR(64),
    reason          TEXT,
    duration_sec    INTEGER,
    channel_id      VARCHAR(32),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_moderation_infractions_user_recent
    ON moderation_infractions (guild_id, user_discord_id, infraction_type, created_at DESC);
