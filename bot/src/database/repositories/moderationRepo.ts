import { Pool } from 'pg';

export interface RecordInfractionInput {
  guildId: string;
  userDiscordId: string;
  moderatorId?: string | null;
  infractionType: 'ANTISPAM' | 'MUTE' | 'UNMUTE' | 'PURGE';
  ruleName?: string | null;
  reason?: string | null;
  durationSec?: number | null;
  channelId?: string | null;
}

export class ModerationRepository {
  constructor(private readonly pool: Pool) {}

  async recordInfraction(input: RecordInfractionInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO moderation_infractions
         (guild_id, user_discord_id, moderator_id, infraction_type, rule_name, reason, duration_sec, channel_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        input.guildId,
        input.userDiscordId,
        input.moderatorId ?? null,
        input.infractionType,
        input.ruleName ?? null,
        input.reason ?? null,
        input.durationSec ?? null,
        input.channelId ?? null,
      ]
    );
  }

  /**
   * Counts recent antispam offenses for escalation calculation within `windowMinutes`.
   */
  async countRecentAntispamInfractions(
    guildId: string,
    userDiscordId: string,
    windowMinutes: number
  ): Promise<number> {
    const res = await this.pool.query(
      `SELECT COUNT(*)::int AS cnt
       FROM moderation_infractions
       WHERE guild_id = $1
         AND user_discord_id = $2
         AND infraction_type = 'ANTISPAM'
         AND created_at >= NOW() - ($3 || ' minutes')::interval`,
      [guildId, userDiscordId, windowMinutes]
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }
}
