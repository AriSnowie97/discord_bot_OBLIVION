import { Collection, REST, Routes } from 'discord.js';
import { BotEnv } from '../config/env';
import { configCommand } from './config';
import { linkCommand } from './link';
import { linkAdminCommand } from './linkAdmin';
import { muteCommand } from './mute';
import { onlineCommand } from './online';
import { profileCommand } from './profile';
import { purgeCommand } from './purge';
import { syncCommand } from './sync';
import { ticketCommand } from './ticket';
import { BotCommand } from './types';
import { unlinkCommand } from './unlink';
import { unmuteCommand } from './unmute';

export function buildCommandCollection(): Collection<string, BotCommand> {
  const allCommands: BotCommand[] = [
    linkCommand,
    linkAdminCommand,
    unlinkCommand,
    profileCommand,
    onlineCommand,
    syncCommand,
    ticketCommand,
    purgeCommand,
    muteCommand,
    unmuteCommand,
    configCommand,
  ];

  const collection = new Collection<string, BotCommand>();
  for (const cmd of allCommands) {
    collection.set(cmd.data.name, cmd);
  }
  return collection;
}

export async function registerGuildCommands(
  env: BotEnv,
  commands: Collection<string, BotCommand>
): Promise<void> {
  const rest = new REST({ version: '10' }).setToken(env.discordToken);
  const body = commands.map((cmd) => cmd.data.toJSON());

  await rest.put(Routes.applicationGuildCommands(env.discordClientId, env.discordGuildId), {
    body,
  });
  console.log(`[Commands] Registered ${body.length} guild slash commands.`);
}
