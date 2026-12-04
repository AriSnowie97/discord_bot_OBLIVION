import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

export interface BotEnv {
  discordToken: string;
  discordClientId: string;
  discordGuildId: string;
  databaseUrl?: string;
  pgHost: string;
  pgPort: number;
  pgDatabase: string;
  pgUser: string;
  pgPassword: string;
  pgSsl: boolean;
  configPath: string;
  localePath: string;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function loadEnv(): BotEnv {
  const databaseUrl = process.env.DATABASE_URL?.trim() || undefined;
  const pgHost = process.env.PGHOST?.trim() || '127.0.0.1';
  const pgPort = Number(process.env.PGPORT || '5432');
  const pgDatabase = process.env.PGDATABASE?.trim() || 'oblivion_bot';
  const pgUser = process.env.PGUSER?.trim() || 'oblivion_bot';
  const pgPassword = process.env.PGPASSWORD ?? '';
  const pgSsl = (process.env.PGSSL || 'false').toLowerCase() === 'true';

  if (!Number.isInteger(pgPort) || pgPort <= 0 || pgPort > 65535) {
    throw new Error(`Invalid PGPORT value: ${process.env.PGPORT}`);
  }

  return {
    discordToken: requireEnv('DISCORD_TOKEN'),
    discordClientId: requireEnv('DISCORD_CLIENT_ID'),
    discordGuildId: requireEnv('DISCORD_GUILD_ID'),
    databaseUrl,
    pgHost,
    pgPort,
    pgDatabase,
    pgUser,
    pgPassword,
    pgSsl,
    configPath: path.resolve(process.env.CONFIG_PATH || path.join(process.cwd(), 'config.yml')),
    localePath: path.resolve(process.env.LOCALE_PATH || path.join(process.cwd(), 'locales', 'uk.json')),
  };
}
