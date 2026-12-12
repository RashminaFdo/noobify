import 'dotenv/config';
import { ActivityType, Client, Collection, Events, GatewayIntentBits } from 'discord.js';
import { commands } from './commands/index.js';
import { ensureYtDlp, getFfmpegPath } from './services/binaries.js';
import { playerManager } from './services/playerManager.js';
import { handleRequestChannelMessage } from './services/requestChannel.js';
import { announceUpdateIfNeeded } from './services/changelog.js';
import { handleButtonInteraction } from './interactions/buttons.js';
import { handleSelectMenuInteraction } from './interactions/selects.js';
import { handleModalInteraction } from './interactions/modals.js';
import { buildErrorEmbed } from './utils/embeds.js';
import { startWebServer } from './web/server.js';

const token = process.env.DISCORD_TOKEN;

if (!token || token === 'your_discord_bot_token_here') {
  console.error('[Noobify] Missing DISCORD_TOKEN in .env! Run `npm run setup` or copy .env.example to .env and paste your Discord Bot Token.');
  process.exit(1);
}

// Pre-warm binaries on boot
console.log(`[Noobify] FFmpeg binary: ${getFfmpegPath()}`);
ensureYtDlp()
  .then((p) => console.log(`[Noobify] yt-dlp ready: ${p}`))
  .catch((err) => console.warn(`[Noobify] yt-dlp pre-warm warning: ${err.message}`));

function createBotClient(withMessageContent = true) {
  const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates];
  if (withMessageContent) {
    intents.push(GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent);
  }

  const client = new Client({ intents });
  client.commands = new Collection();
  for (const command of commands) {
    client.commands.set(command.data.name, command);
  }

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`[Noobify] Online as ${readyClient.user.tag} in ${readyClient.guilds.cache.size} server(s)!`);
    readyClient.user.setActivity('/play • Noobverse Music 24/7', { type: ActivityType.Listening });
    playerManager.init(readyClient);
    await playerManager.restore247Sessions(readyClient);
    await announceUpdateIfNeeded(readyClient);
    startWebServer(readyClient);
  });

  // 24/7 vs Auto-Leave detection when humans leave voice channels
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    const guildId = oldState.guild?.id || newState.guild?.id;
    const player = playerManager.get(guildId);
    if (!player || !player.voiceChannelId) return;

    const botVc = oldState.guild.channels.cache.get(player.voiceChannelId);
    if (!botVc || !botVc.isVoiceBased()) return;

    const humansRemaining = botVc.members.filter((m) => !m.user.bot).size;
    player.handleVoiceChannelEmpty(humansRemaining === 0);
  });

  // Zero-command #noobify-requests channel listener
  client.on(Events.MessageCreate, async (message) => {
    try {
      await handleRequestChannelMessage(message, playerManager);
    } catch (err) {
      console.error('[RequestChannel] Error:', err.message);
    }
  });

  // Slash commands, Autocomplete, Buttons, Selects & Modals
  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (interaction.isAutocomplete()) {
        const cmd = client.commands.get(interaction.commandName);
        if (cmd?.autocomplete) {
          await cmd.autocomplete(interaction);
        }
        return;
      }

      if (interaction.isButton()) {
        await handleButtonInteraction(interaction);
        return;
      }

      if (interaction.isStringSelectMenu()) {
        await handleSelectMenuInteraction(interaction);
        return;
      }

      if (interaction.isModalSubmit()) {
        await handleModalInteraction(interaction);
        return;
      }

      if (!interaction.isChatInputCommand()) return;

      const cmd = client.commands.get(interaction.commandName);
      if (!cmd) return;
      await cmd.execute(interaction);
    } catch (err) {
      console.error(`[Noobify] Interaction error:`, err);
      const reply = { embeds: [buildErrorEmbed('An unexpected error occurred while running that action.')], ephemeral: true };
      if (interaction.isRepliable()) {
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(reply).catch(() => {});
        } else {
          await interaction.reply(reply).catch(() => {});
        }
      }
    }
  });

  client.on(Events.Error, (err) => {
    console.error('[Noobify] Discord client error:', err);
  });

  return client;
}

process.on('unhandledRejection', (err) => {
  console.error('[Noobify] Unhandled promise rejection:', err);
});

async function start() {
  try {
    const client = createBotClient(true);
    await client.login(token);
  } catch (err) {
    // Graceful fallback if Message Content Intent hasn't been toggled in Discord Developer Portal yet!
    if (String(err?.code || err?.message).includes('DisallowedIntents') || err?.code === 4014) {
      console.warn(
        '[Noobify] Message Content Intent is not enabled in Discord Developer Portal. Retrying without it (all slash commands & buttons still work 100%; toggle Message Content Intent later if using #noobify-requests).'
      );
      const fallbackClient = createBotClient(false);
      await fallbackClient.login(token);
    } else {
      console.error('[Noobify] Failed to login:', err);
      process.exit(1);
    }
  }
}

start();
