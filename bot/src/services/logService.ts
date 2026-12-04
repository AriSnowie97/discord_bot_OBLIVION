import { Client, ColorResolvable, EmbedBuilder, TextBasedChannel } from 'discord.js';
import { ConfigManager, isValidSnowflake } from '../config/configManager';

export type LogCategory = 'moderation' | 'tickets' | 'sync' | 'errors';

export interface LogEntry {
  title: string;
  description?: string;
  color?: ColorResolvable;
  fields?: Array<{ name: string; value: string; inline?: boolean }>;
  footer?: string;
}

const DEFAULT_COLORS: Record<LogCategory, ColorResolvable> = {
  moderation: 0xed4245,
  tickets: 0x5865f2,
  sync: 0x57f287,
  errors: 0xfaa61a,
};

export class LogService {
  constructor(
    private readonly client: Client,
    private readonly configManager: ConfigManager
  ) {}

  async send(category: LogCategory, entry: LogEntry): Promise<void> {
    const channelId = this.resolveChannelId(category);
    if (!isValidSnowflake(channelId)) {
      return;
    }

    try {
      const channel = await this.client.channels.fetch(channelId);
      if (!channel || !channel.isTextBased() || !('send' in channel)) {
        return;
      }

      const embed = new EmbedBuilder()
        .setTitle(entry.title.slice(0, 256))
        .setColor(entry.color ?? DEFAULT_COLORS[category])
        .setTimestamp();

      if (entry.description) {
        embed.setDescription(entry.description.slice(0, 4096));
      }

      if (entry.fields && entry.fields.length > 0) {
        embed.addFields(
          entry.fields.slice(0, 25).map((f) => ({
            name: f.name.slice(0, 256),
            value: (f.value || '—').slice(0, 1024),
            inline: f.inline ?? false,
          }))
        );
      }

      if (entry.footer) {
        embed.setFooter({ text: entry.footer.slice(0, 2048) });
      }

      await (channel as TextBasedChannel & { send: (opts: { embeds: EmbedBuilder[] }) => Promise<unknown> }).send({
        embeds: [embed],
      });
    } catch (err) {
      console.error(`[LogService] Failed to send ${category} log:`, err);
    }
  }

  async logError(context: string, error: unknown): Promise<void> {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    const stack = error instanceof Error && error.stack ? error.stack.slice(0, 1000) : undefined;
    console.error(`[Error][${context}]`, error);

    await this.send('errors', {
      title: `Помилка: ${context}`,
      color: 0xed4245,
      description: `\`\`\`\n${message.slice(0, 1500)}\n\`\`\``,
      fields: stack ? [{ name: 'Stack trace', value: `\`\`\`\n${stack}\n\`\`\`` }] : undefined,
    });
  }

  private resolveChannelId(category: LogCategory): string {
    const logs = this.configManager.config.logs;
    switch (category) {
      case 'moderation':
        return logs.moderationChannelId;
      case 'tickets':
        return logs.ticketsChannelId;
      case 'sync':
        return logs.syncChannelId;
      case 'errors':
        return logs.errorsChannelId;
    }
  }
}
