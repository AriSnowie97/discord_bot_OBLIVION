import { Pool } from 'pg';

export interface TicketRecord {
  id: number;
  ticketNumber: number;
  guildId: string;
  channelId: string;
  authorDiscordId: string;
  authorMcUuid: string | null;
  authorMcName: string | null;
  status: 'OPEN' | 'CLOSING' | 'CLOSED';
  createdAt: Date;
  closedAt: Date | null;
  closedByDiscordId: string | null;
}

function mapRow(row: Record<string, unknown>): TicketRecord {
  return {
    id: Number(row.id),
    ticketNumber: Number(row.ticket_number),
    guildId: String(row.guild_id),
    channelId: String(row.channel_id),
    authorDiscordId: String(row.author_discord_id),
    authorMcUuid: row.author_mc_uuid ? String(row.author_mc_uuid) : null,
    authorMcName: row.author_mc_name ? String(row.author_mc_name) : null,
    status: row.status as 'OPEN' | 'CLOSING' | 'CLOSED',
    createdAt: new Date(String(row.created_at)),
    closedAt: row.closed_at ? new Date(String(row.closed_at)) : null,
    closedByDiscordId: row.closed_by_discord_id ? String(row.closed_by_discord_id) : null,
  };
}

export class TicketRepository {
  constructor(private readonly pool: Pool) {}

  async allocateNextNumber(): Promise<number> {
    const res = await this.pool.query("SELECT nextval('ticket_number_seq')::int AS num");
    return Number(res.rows[0].num);
  }

  async findOpenByAuthor(guildId: string, authorDiscordId: string): Promise<TicketRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM tickets
       WHERE guild_id = $1 AND author_discord_id = $2 AND status = 'OPEN'
       ORDER BY created_at DESC`,
      [guildId, authorDiscordId]
    );
    return res.rows.map((r) => mapRow(r));
  }

  async findByChannelId(channelId: string): Promise<TicketRecord | null> {
    const res = await this.pool.query('SELECT * FROM tickets WHERE channel_id = $1', [channelId]);
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  async create(params: {
    ticketNumber: number;
    guildId: string;
    channelId: string;
    authorDiscordId: string;
    authorMcUuid: string | null;
    authorMcName: string | null;
  }): Promise<TicketRecord> {
    const res = await this.pool.query(
      `INSERT INTO tickets (ticket_number, guild_id, channel_id, author_discord_id, author_mc_uuid, author_mc_name, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'OPEN')
       RETURNING *`,
      [
        params.ticketNumber,
        params.guildId,
        params.channelId,
        params.authorDiscordId,
        params.authorMcUuid,
        params.authorMcName,
      ]
    );
    return mapRow(res.rows[0]);
  }

  async markClosing(channelId: string, closedByDiscordId: string): Promise<TicketRecord | null> {
    const res = await this.pool.query(
      `UPDATE tickets
       SET status = 'CLOSING', closed_by_discord_id = $2, closed_at = NOW()
       WHERE channel_id = $1 AND status = 'OPEN'
       RETURNING *`,
      [channelId, closedByDiscordId]
    );
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  async markClosed(channelId: string, closedByDiscordId?: string): Promise<void> {
    await this.pool.query(
      `UPDATE tickets
       SET status = 'CLOSED',
           closed_at = COALESCE(closed_at, NOW()),
           closed_by_discord_id = COALESCE(closed_by_discord_id, $2)
       WHERE channel_id = $1`,
      [channelId, closedByDiscordId ?? null]
    );
  }
}
