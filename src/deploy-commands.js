import 'dotenv/config';
import { REST, Routes } from 'discord.js';
import { commands } from './commands/index.js';

const token = process.env.DISCORD_TOKEN;
const clientId = process.env.DISCORD_CLIENT_ID;
const guildId = process.env.DISCORD_GUILD_ID;

if (!token || !clientId) {
  console.error('Missing DISCORD_TOKEN or DISCORD_CLIENT_ID in .env. Run `npm run setup` or copy .env.example to .env.');
  process.exit(1);
}

const body = commands.map((cmd) => cmd.data.toJSON());
const rest = new REST({ version: '10' }).setToken(token);

try {
  if (guildId) {
    console.log(`[Noobify] Deploying ${body.length} slash commands to Noobverse guild ${guildId}...`);
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
    console.log(`[Noobify] Successfully deployed ${body.length} guild slash commands!`);
  } else {
    console.log(`[Noobify] Deploying ${body.length} global slash commands...`);
    await rest.put(Routes.applicationCommands(clientId), { body });
    console.log(`[Noobify] Successfully deployed ${body.length} global slash commands!`);
  }
} catch (err) {
  console.error('[Noobify] Failed to deploy slash commands:', err);
  process.exit(1);
}
