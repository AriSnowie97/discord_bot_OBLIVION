import { Pool, PoolConfig } from 'pg';
import { BotEnv } from '../config/env';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS linked_accounts (
    discord_id  VARCHAR(32) PRIMARY KEY,
    mc_uuid     UUID NOT NULL UNIQUE,
    mc_name     VARCHAR(32) NOT NULL,
    linked_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    linked_by   VARCHAR(64) NOT NULL DEFAULT 'self'
);
CREATE INDEX IF NOT EXISTS idx_linked_accounts_mc_name_lower
    ON linked_accounts (LOWER(mc_name));

CREATE TABLE IF NOT EXISTS link_codes (
    code        VARCHAR(16) PRIMARY KEY,
    discord_id  VARCHAR(32) NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at  TIMESTAMPTZ NOT NULL,
    used_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_link_codes_discord_id ON link_codes (discord_id);
CREATE INDEX IF NOT EXISTS idx_link_codes_expires_at ON link_codes (expires_at);

CREATE TABLE IF NOT EXISTS player_groups (
    mc_uuid       UUID PRIMARY KEY,
    mc_name       VARCHAR(32) NOT NULL,
    primary_group VARCHAR(64) NOT NULL DEFAULT 'default',
    groups_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS online_players (
    mc_uuid        UUID PRIMARY KEY,
    mc_name        VARCHAR(32) NOT NULL,
    current_server VARCHAR(64) NOT NULL,
    joined_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_online_players_server ON online_players (LOWER(current_server));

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
    ON sync_events (id) WHERE processed_at IS NULL;

CREATE TABLE IF NOT EXISTS bot_requests (
    id           BIGSERIAL PRIMARY KEY,
    request_type VARCHAR(64) NOT NULL,
    payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
    status       VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    result       JSONB,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_bot_requests_pending
    ON bot_requests (id) WHERE status = 'PENDING';

CREATE TABLE IF NOT EXISTS plugin_heartbeat (
    plugin_id     VARCHAR(64) PRIMARY KEY,
    online_count  INTEGER NOT NULL DEFAULT 0,
    proxy_started TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tickets (
    id                   BIGSERIAL PRIMARY KEY,
    ticket_number        INTEGER NOT NULL UNIQUE,
    guild_id             VARCHAR(32) NOT NULL,
    channel_id           VARCHAR(32) NOT NULL UNIQUE,
    author_discord_id    VARCHAR(32) NOT NULL,
    author_mc_uuid       UUID,
    author_mc_name       VARCHAR(32),
    status               VARCHAR(16) NOT NULL DEFAULT 'OPEN',
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at            TIMESTAMPTZ,
    closed_by_discord_id VARCHAR(32)
);
CREATE SEQUENCE IF NOT EXISTS ticket_number_seq START 1;
CREATE INDEX IF NOT EXISTS idx_tickets_author_open
    ON tickets (guild_id, author_discord_id) WHERE status = 'OPEN';

CREATE TABLE IF NOT EXISTS moderation_infractions (
    id              BIGSERIAL PRIMARY KEY,
    guild_id        VARCHAR(32) NOT NULL,
    user_discord_id VARCHAR(32) NOT NULL,
    moderator_id    VARCHAR(32),
    infraction_type VARCHAR(32) NOT NULL,
    rule_name       VARCHAR(64),
    reason          TEXT,
    duration_sec    INTEGER,
    channel_id      VARCHAR(32),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_moderation_infractions_user_recent
    ON moderation_infractions (guild_id, user_discord_id, infraction_type, created_at DESC);
`;

export function buildPgConnectionConfig(env: BotEnv): PoolConfig {
  const ssl = env.pgSsl ? { rejectUnauthorized: false } : undefined;
  if (env.databaseUrl) {
    return {
      connectionString: env.databaseUrl,
      ssl,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      keepAlive: true,
    };
  }
  return {
    host: env.pgHost,
    port: env.pgPort,
    database: env.pgDatabase,
    user: env.pgUser,
    password: env.pgPassword,
    ssl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
  };
}

export class DatabasePool {
  public readonly pool: Pool;

  constructor(private readonly env: BotEnv) {
    this.pool = new Pool(buildPgConnectionConfig(env));
    this.pool.on('error', (err) => {
      console.error('[PostgreSQL Pool] Unexpected idle client error:', err);
    });
  }

  getEnv(): BotEnv {
    return this.env;
  }

  async initSchema(): Promise<void> {
    await this.pool.query(SCHEMA_SQL);
  }

  async isHealthy(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
