import { Pool } from 'pg';
import { PG_CHANNEL_BOT_TO_MC } from '../listener';

export interface SyncEventRow {
  id: number;
  eventType: string;
  mcUuid: string | null;
  discordId: string | null;
  payload: Record<string, unknown>;
  createdAt: Date;
}

export interface BotRequestRow {
  id: number;
  requestType: string;
  payload: Record<string, unknown>;
  status: 'PENDING' | 'COMPLETED' | 'FAILED';
  result: Record<string, unknown> | null;
  createdAt: Date;
  processedAt: Date | null;
}

export class SyncEventRepository {
  constructor(private readonly pool: Pool) {}

  async fetchUnprocessedEvents(limit = 200): Promise<SyncEventRow[]> {
    const res = await this.pool.query(
      `SELECT id, event_type, mc_uuid, discord_id, payload, created_at
       FROM sync_events
       WHERE processed_at IS NULL
       ORDER BY id ASC
       LIMIT $1`,
      [limit]
    );
    return res.rows.map((row) => ({
      id: Number(row.id),
      eventType: String(row.event_type),
      mcUuid: row.mc_uuid ? String(row.mc_uuid) : null,
      discordId: row.discord_id ? String(row.discord_id) : null,
      payload: (row.payload && typeof row.payload === 'object' ? row.payload : {}) as Record<string, unknown>,
      createdAt: new Date(row.created_at),
    }));
  }

  async markEventProcessed(eventId: number): Promise<void> {
    await this.pool.query('UPDATE sync_events SET processed_at = NOW() WHERE id = $1', [eventId]);
  }

  async pruneOldEvents(days = 7): Promise<void> {
    await this.pool.query(
      `DELETE FROM sync_events
       WHERE processed_at IS NOT NULL
         AND processed_at < NOW() - ($1 || ' days')::interval`,
      [days]
    );
    await this.pool.query(
      `DELETE FROM bot_requests
       WHERE status <> 'PENDING'
         AND created_at < NOW() - ($1 || ' days')::interval`,
      [days]
    );
  }

  async enqueueBotRequest(requestType: string, payload: Record<string, unknown>): Promise<number> {
    const res = await this.pool.query(
      `INSERT INTO bot_requests (request_type, payload, status)
       VALUES ($1, $2::jsonb, 'PENDING')
       RETURNING id`,
      [requestType, JSON.stringify(payload)]
    );
    const id = Number(res.rows[0].id);
    await this.pool.query('SELECT pg_notify($1, $2)', [PG_CHANNEL_BOT_TO_MC, String(id)]);
    return id;
  }

  async getBotRequest(id: number): Promise<BotRequestRow | null> {
    const res = await this.pool.query(
      `SELECT id, request_type, payload, status, result, created_at, processed_at
       FROM bot_requests
       WHERE id = $1`,
      [id]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: Number(row.id),
      requestType: String(row.request_type),
      payload: (row.payload && typeof row.payload === 'object' ? row.payload : {}) as Record<string, unknown>,
      status: row.status as 'PENDING' | 'COMPLETED' | 'FAILED',
      result: (row.result && typeof row.result === 'object' ? row.result : null) as Record<string, unknown> | null,
      createdAt: new Date(row.created_at),
      processedAt: row.processed_at ? new Date(row.processed_at) : null,
    };
  }

  /**
   * Sends a request to the Velocity plugin and polls briefly until completed/failed or timed out.
   */
  async sendAndAwaitRequest(
    requestType: string,
    payload: Record<string, unknown>,
    timeoutMs: number
  ): Promise<BotRequestRow | null> {
    const requestId = await this.enqueueBotRequest(requestType, payload);
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      const row = await this.getBotRequest(requestId);
      if (row && row.status !== 'PENDING') {
        return row;
      }
    }
    return null;
  }
}
