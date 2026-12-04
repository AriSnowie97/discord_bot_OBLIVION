import { Client } from 'pg';
import { BotEnv } from '../config/env';
import { buildPgConnectionConfig } from './pool';

export const PG_CHANNEL_MC_TO_BOT = 'oblivion_mc_to_bot';
export const PG_CHANNEL_BOT_TO_MC = 'oblivion_bot_to_mc';

export interface PgListenerCallbacks {
  onNotification: (payload: string) => void;
  onConnected: (isReconnect: boolean) => void;
  onError: (err: Error) => void;
}

/**
 * Dedicated PostgreSQL LISTEN client with TCP keepalive, periodic heartbeat,
 * and exponential-backoff automatic reconnection.
 */
export class PgEventListener {
  private client: Client | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private connectedOnce = false;
  private backoffMs = 1000;

  constructor(
    private readonly env: BotEnv,
    private readonly callbacks: PgListenerCallbacks
  ) {}

  async start(): Promise<void> {
    this.stopped = false;
    await this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.client) {
      try {
        await this.client.end();
      } catch {
        // Ignore shutdown errors
      }
      this.client = null;
    }
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;

    const cfg = buildPgConnectionConfig(this.env);
    const client = new Client({
      connectionString: cfg.connectionString,
      host: cfg.host,
      port: cfg.port,
      database: cfg.database,
      user: cfg.user,
      password: cfg.password,
      ssl: cfg.ssl,
      keepAlive: true,
      connectionTimeoutMillis: 10_000,
    });

    this.client = client;

    client.on('notification', (msg) => {
      if (msg.channel === PG_CHANNEL_MC_TO_BOT) {
        this.callbacks.onNotification(msg.payload ?? '');
      }
    });

    client.on('error', (err) => {
      console.error('[PgListener] Connection error:', err.message);
      this.callbacks.onError(err);
      this.scheduleReconnect();
    });

    client.on('end', () => {
      if (!this.stopped) {
        console.warn('[PgListener] Connection closed unexpectedly. Scheduling reconnect...');
        this.scheduleReconnect();
      }
    });

    try {
      await client.connect();
      await client.query(`LISTEN ${PG_CHANNEL_MC_TO_BOT}`);
      const isReconnect = this.connectedOnce;
      this.connectedOnce = true;
      this.backoffMs = 1000;
      console.log(`[PgListener] Listening on PostgreSQL channel "${PG_CHANNEL_MC_TO_BOT}"`);

      this.startHeartbeat(client);
      this.callbacks.onConnected(isReconnect);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      console.error('[PgListener] Failed to connect:', error.message);
      this.callbacks.onError(error);
      try {
        await client.end();
      } catch {
        // ignore
      }
      this.client = null;
      this.scheduleReconnect();
    }
  }

  private startHeartbeat(client: Client): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
    }
    this.heartbeatTimer = setInterval(() => {
      if (this.stopped || this.client !== client) return;
      client.query('SELECT 1').catch((err) => {
        console.warn('[PgListener] Heartbeat failed:', err instanceof Error ? err.message : err);
        this.scheduleReconnect();
      });
    }, 30_000);
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    const oldClient = this.client;
    this.client = null;
    if (oldClient) {
      oldClient.removeAllListeners();
      oldClient.end().catch(() => {});
    }

    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, 30_000);

    console.log(`[PgListener] Reconnecting in ${delay}ms...`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }
}
