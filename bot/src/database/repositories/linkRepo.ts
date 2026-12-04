import crypto from 'crypto';
import { Pool } from 'pg';

export interface LuckPermsGroupEntry {
  name: string;
  weight: number | null;
}

export interface LinkedAccount {
  discordId: string;
  mcUuid: string;
  mcName: string;
  linkedAt: Date;
  linkedBy: string;
}

export interface PlayerGroupsRecord {
  mcUuid: string;
  mcName: string;
  primaryGroup: string;
  groups: LuckPermsGroupEntry[];
  updatedAt: Date;
}

export interface OnlinePlayerRecord {
  mcUuid: string;
  mcName: string;
  currentServer: string;
  joinedAt: Date;
  updatedAt: Date;
}

export interface FullPlayerSyncSnapshot {
  discordId: string;
  mcUuid: string;
  mcName: string;
  linkedAt: Date;
  linkedBy: string;
  primaryGroup: string;
  groups: LuckPermsGroupEntry[];
  currentServer: string | null;
}

export interface PluginHeartbeatRecord {
  pluginId: string;
  onlineCount: number;
  proxyStarted: Date;
  lastSeen: Date;
}

function parseGroupsJson(raw: unknown): LuckPermsGroupEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: LuckPermsGroupEntry[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      entries.push({ name: item.toLowerCase(), weight: null });
    } else if (item && typeof item === 'object' && 'name' in item) {
      const obj = item as { name: unknown; weight?: unknown };
      if (typeof obj.name === 'string' && obj.name.trim().length > 0) {
        const w = typeof obj.weight === 'number' && Number.isFinite(obj.weight) ? obj.weight : null;
        entries.push({ name: obj.name.toLowerCase(), weight: w });
      }
    }
  }
  return entries;
}

export class LinkRepository {
  constructor(private readonly pool: Pool) {}

  async createLinkCode(discordId: string, length: number, ttlMinutes: number): Promise<string> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Remove previous unused codes for this user and expired codes
      await client.query('DELETE FROM link_codes WHERE discord_id = $1 AND used_at IS NULL', [discordId]);
      await client.query('DELETE FROM link_codes WHERE expires_at < NOW() - INTERVAL \'1 hour\'');

      const min = Math.pow(10, length - 1);
      const max = Math.pow(10, length) - 1;

      for (let attempt = 0; attempt < 10; attempt++) {
        const code = String(crypto.randomInt(min, max + 1));
        const res = await client.query(
          `INSERT INTO link_codes (code, discord_id, expires_at)
           VALUES ($1, $2, NOW() + ($3 || ' minutes')::interval)
           ON CONFLICT (code) DO NOTHING
           RETURNING code`,
          [code, discordId, ttlMinutes]
        );
        if (res.rowCount && res.rowCount > 0) {
          await client.query('COMMIT');
          return code;
        }
      }
      throw new Error('Failed to generate a unique link code after 10 attempts');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async findByDiscordId(discordId: string): Promise<LinkedAccount | null> {
    const res = await this.pool.query(
      `SELECT discord_id, mc_uuid, mc_name, linked_at, linked_by
       FROM linked_accounts
       WHERE discord_id = $1`,
      [discordId]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      discordId: row.discord_id,
      mcUuid: row.mc_uuid,
      mcName: row.mc_name,
      linkedAt: new Date(row.linked_at),
      linkedBy: row.linked_by,
    };
  }

  async findByMcUuid(mcUuid: string): Promise<LinkedAccount | null> {
    const res = await this.pool.query(
      `SELECT discord_id, mc_uuid, mc_name, linked_at, linked_by
       FROM linked_accounts
       WHERE mc_uuid = $1`,
      [mcUuid]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      discordId: row.discord_id,
      mcUuid: row.mc_uuid,
      mcName: row.mc_name,
      linkedAt: new Date(row.linked_at),
      linkedBy: row.linked_by,
    };
  }

  async findByMcName(mcName: string): Promise<LinkedAccount | null> {
    const res = await this.pool.query(
      `SELECT discord_id, mc_uuid, mc_name, linked_at, linked_by
       FROM linked_accounts
       WHERE LOWER(mc_name) = LOWER($1)`,
      [mcName]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      discordId: row.discord_id,
      mcUuid: row.mc_uuid,
      mcName: row.mc_name,
      linkedAt: new Date(row.linked_at),
      linkedBy: row.linked_by,
    };
  }

  async deleteByDiscordId(discordId: string): Promise<LinkedAccount | null> {
    const res = await this.pool.query(
      `DELETE FROM linked_accounts
       WHERE discord_id = $1
       RETURNING discord_id, mc_uuid, mc_name, linked_at, linked_by`,
      [discordId]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      discordId: row.discord_id,
      mcUuid: row.mc_uuid,
      mcName: row.mc_name,
      linkedAt: new Date(row.linked_at),
      linkedBy: row.linked_by,
    };
  }

  async deleteByMcName(mcName: string): Promise<LinkedAccount | null> {
    const res = await this.pool.query(
      `DELETE FROM linked_accounts
       WHERE LOWER(mc_name) = LOWER($1)
       RETURNING discord_id, mc_uuid, mc_name, linked_at, linked_by`,
      [mcName]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      discordId: row.discord_id,
      mcUuid: row.mc_uuid,
      mcName: row.mc_name,
      linkedAt: new Date(row.linked_at),
      linkedBy: row.linked_by,
    };
  }

  async getFullSnapshotByDiscordId(discordId: string): Promise<FullPlayerSyncSnapshot | null> {
    const res = await this.pool.query(
      `SELECT la.discord_id,
              la.mc_uuid,
              COALESCE(op.mc_name, pg.mc_name, la.mc_name) AS mc_name,
              la.linked_at,
              la.linked_by,
              COALESCE(pg.primary_group, 'default') AS primary_group,
              COALESCE(pg.groups_json, '[]'::jsonb) AS groups_json,
              op.current_server
       FROM linked_accounts la
       LEFT JOIN player_groups pg ON pg.mc_uuid = la.mc_uuid
       LEFT JOIN online_players op ON op.mc_uuid = la.mc_uuid
       WHERE la.discord_id = $1`,
      [discordId]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      discordId: row.discord_id,
      mcUuid: row.mc_uuid,
      mcName: row.mc_name,
      linkedAt: new Date(row.linked_at),
      linkedBy: row.linked_by,
      primaryGroup: String(row.primary_group || 'default').toLowerCase(),
      groups: parseGroupsJson(row.groups_json),
      currentServer: row.current_server ? String(row.current_server) : null,
    };
  }

  async getAllFullSnapshots(): Promise<FullPlayerSyncSnapshot[]> {
    const res = await this.pool.query(
      `SELECT la.discord_id,
              la.mc_uuid,
              COALESCE(op.mc_name, pg.mc_name, la.mc_name) AS mc_name,
              la.linked_at,
              la.linked_by,
              COALESCE(pg.primary_group, 'default') AS primary_group,
              COALESCE(pg.groups_json, '[]'::jsonb) AS groups_json,
              op.current_server
       FROM linked_accounts la
       LEFT JOIN player_groups pg ON pg.mc_uuid = la.mc_uuid
       LEFT JOIN online_players op ON op.mc_uuid = la.mc_uuid`
    );
    return res.rows.map((row) => ({
      discordId: row.discord_id,
      mcUuid: row.mc_uuid,
      mcName: row.mc_name,
      linkedAt: new Date(row.linked_at),
      linkedBy: row.linked_by,
      primaryGroup: String(row.primary_group || 'default').toLowerCase(),
      groups: parseGroupsJson(row.groups_json),
      currentServer: row.current_server ? String(row.current_server) : null,
    }));
  }

  async getLinkedCount(): Promise<number> {
    const res = await this.pool.query('SELECT COUNT(*)::int AS cnt FROM linked_accounts');
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async getOnlinePlayers(): Promise<OnlinePlayerRecord[]> {
    const res = await this.pool.query(
      `SELECT mc_uuid, mc_name, current_server, joined_at, updated_at
       FROM online_players
       ORDER BY current_server, mc_name`
    );
    return res.rows.map((row) => ({
      mcUuid: row.mc_uuid,
      mcName: row.mc_name,
      currentServer: row.current_server,
      joinedAt: new Date(row.joined_at),
      updatedAt: new Date(row.updated_at),
    }));
  }

  async getOnlineCountByServer(): Promise<{ total: number; byServer: Map<string, number> }> {
    const res = await this.pool.query(
      `SELECT LOWER(current_server) AS srv, COUNT(*)::int AS cnt
       FROM online_players
       GROUP BY LOWER(current_server)`
    );
    const byServer = new Map<string, number>();
    let total = 0;
    for (const row of res.rows) {
      const cnt = Number(row.cnt ?? 0);
      byServer.set(String(row.srv), cnt);
      total += cnt;
    }
    return { total, byServer };
  }

  async getLatestPluginHeartbeat(): Promise<PluginHeartbeatRecord | null> {
    const res = await this.pool.query(
      `SELECT plugin_id, online_count, proxy_started, last_seen
       FROM plugin_heartbeat
       ORDER BY last_seen DESC
       LIMIT 1`
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      pluginId: row.plugin_id,
      onlineCount: Number(row.online_count ?? 0),
      proxyStarted: new Date(row.proxy_started),
      lastSeen: new Date(row.last_seen),
    };
  }
}
