import 'dotenv/config';
import { ActivityType, Client, Collection, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import { commands } from './commands/index.js';
import { ensureYtDlp, getFfmpegPath, getMasterCookiesPath } from './services/binaries.js';
import { startCookieKeeperDaemon } from './services/cookieKeeper.js';
import { prewarmYouTubeEngine } from './services/youtubeAuth.js';
import { playerManager } from './services/playerManager.js';
import { handleRequestChannelMessage } from './services/requestChannel.js';
import { announceUpdateIfNeeded } from './services/changelog.js';
import { initCookieAlert } from './services/cookieAlert.js';
import { handleButtonInteraction } from './interactions/buttons.js';
import { handleSelectMenuInteraction } from './interactions/selects.js';
import { handleModalInteraction } from './interactions/modals.js';
import { buildErrorEmbed } from './utils/embeds.js';
import { isNoobifyLocked } from './utils/noobguardCheck.js';
import { startWebServer } from './web/server.js';

const token = process.env.DISCORD_TOKEN;

if (!token || token === 'your_discord_bot_token_here') {
  console.error('[Noobify] Missing DISCORD_TOKEN in .env! Run `npm run setup` or copy .env.example to .env and paste your Discord Bot Token.');
  process.exit(1);
}

console.log(`[Noobify] FFmpeg binary: ${getFfmpegPath()}`);
ensureYtDlp()
  .then((p) => console.log(`[Noobify] yt-dlp ready: ${p}`))
  .catch((err) => console.warn(`[Noobify] yt-dlp pre-warm warning: ${err.message}`));

let activeClient = null;
let httpServer = null;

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
    initCookieAlert(readyClient);
    startCookieKeeperDaemon(getMasterCookiesPath);
    prewarmYouTubeEngine().catch((err) =>
      console.warn('[Noobify] YouTube engine prewarm warning:', err?.message || err)
    );
    await playerManager.restore247Sessions(readyClient);
    await announceUpdateIfNeeded(readyClient);
    if (!httpServer) {
      httpServer = startWebServer(readyClient);
    }
  });

  // Track both human listeners leaving AND admins dragging/kicking the bot between voice channels!
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    const voiceChanged =
      oldState.channelId !== newState.channelId ||
      oldState.selfMute !== newState.selfMute ||
      oldState.serverMute !== newState.serverMute ||
      oldState.selfDeaf !== newState.selfDeaf ||
      oldState.serverDeaf !== newState.serverDeaf ||
      oldState.streaming !== newState.streaming;
    if (voiceChanged) {
      const chId = newState.channelId || oldState.channelId || '';
      fetch(`http://127.0.0.1:${process.env.RANKSYNC_PORT || 3090}/internal/voice-poke?channelId=${encodeURIComponent(chId)}`, {
        method: 'POST',
        signal: AbortSignal.timeout(1500),
      }).catch(() => {});
    }

    const guildId = oldState.guild?.id || newState.guild?.id;
    const player = playerManager.get(guildId);
    if (!player) return;

    // 1. Bot itself was moved or disconnected by an admin
    if (client.user && newState.id === client.user.id) {
      if (oldState.channelId && newState.channelId && oldState.channelId !== newState.channelId) {
        player.handleBotMovedChannel(newState.channelId).catch(() => {});
        return;
      }
      if (oldState.channelId && !newState.channelId) {
        if (player.mode247) {
          setTimeout(() => player.rejoin247IfNeeded(), 4000);
        } else {
          playerManager.destroy(guildId);
        }
        return;
      }
    }

    // 2. Human listeners joined or left the bot's voice channel
    if (!player.voiceChannelId) return;
    const botVc = oldState.guild.channels.cache.get(player.voiceChannelId);
    if (!botVc || !botVc.isVoiceBased()) return;

    const humansRemaining = botVc.members.filter((m) => !m.user.bot).size;
    player.handleVoiceChannelEmpty(humansRemaining === 0);
  });

  // Zero-command #noobify-requests channel listener + Always-at-Bottom Voice Chat HUD bump
  client.on(Events.MessageCreate, async (message) => {
    try {
      const handled = await handleRequestChannelMessage(message, playerManager);
      if (handled || !message.guild || message.author.bot) return;

      const player = playerManager.get(message.guild.id);
      if (
        player &&
        player.voiceChannelId &&
        message.channelId === player.voiceChannelId &&
        (player.current || player.hud.vcSlot.message)
      ) {
        player.hud.scheduleBumpToBottom(message.channelId, 1200);
      }
    } catch (err) {
      console.error('[MessageCreate] Error:', err.message);
    }
  });

  const bumpVcHudAfterInteraction = (interaction) => {
    if (!interaction.guildId || !interaction.channelId) return;
    // Exception: Live Lyrics must stay directly UNDER the Live Player HUD!
    if (
      (interaction.isButton() && interaction.customId === 'player:lyrics') ||
      (interaction.isChatInputCommand() && interaction.commandName === 'lyrics')
    ) {
      return;
    }
    const player = playerManager.get(interaction.guildId);
    if (
      player &&
      player.voiceChannelId &&
      interaction.channelId === player.voiceChannelId &&
      (player.current || player.hud.vcSlot.message)
    ) {
      player.hud.scheduleBumpToBottom(interaction.channelId, 700);
    }
  };

  // Slash commands, Autocomplete, Buttons, Selects & Modals
  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      // NoobGuard Control #6: Noobify Music Lock
      if (interaction.user && isNoobifyLocked(interaction.user.id, interaction.member)) {
        if (interaction.isAutocomplete()) {
          return interaction.respond([]).catch(() => {});
        }
        if (interaction.isRepliable()) {
          return interaction.reply({
            embeds: [buildErrorEmbed('🚫 Your **Noobify** music controls are currently restricted by a Noobverse Admin.')],
            flags: MessageFlags.Ephemeral,
          });
        }
        return;
      }

      if (interaction.isAutocomplete()) {
        const cmd = client.commands.get(interaction.commandName);
        if (cmd?.autocomplete) {
          await cmd.autocomplete(interaction);
        }
        return;
      }

      if (interaction.isButton()) {
        await handleButtonInteraction(interaction);
        bumpVcHudAfterInteraction(interaction);
        return;
      }

      if (interaction.isStringSelectMenu()) {
        await handleSelectMenuInteraction(interaction);
        bumpVcHudAfterInteraction(interaction);
        return;
      }

      if (interaction.isModalSubmit()) {
        await handleModalInteraction(interaction);
        bumpVcHudAfterInteraction(interaction);
        return;
      }

      if (!interaction.isChatInputCommand()) return;

      const cmd = client.commands.get(interaction.commandName);
      if (!cmd) return;
      await cmd.execute(interaction);
      bumpVcHudAfterInteraction(interaction);
    } catch (err) {
      console.error(`[Noobify] Interaction error:`, err);
      const reply = {
        embeds: [buildErrorEmbed('An unexpected error occurred while running that action.')],
        flags: MessageFlags.Ephemeral,
      };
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

function gracefulShutdown(signal) {
  console.log(`[Noobify] Received ${signal}, cleaning up audio streams and shutting down...`);
  try {
    playerManager.destroyAll();
  } catch {
    // ignore
  }
  if (httpServer) {
    httpServer.close(() => {});
  }
  if (activeClient) {
    activeClient.destroy();
  }
  setTimeout(() => process.exit(0), 500);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

async function start() {
  try {
    activeClient = createBotClient(true);
    await activeClient.login(token);
  } catch (err) {
    if (String(err?.code || err?.message).includes('DisallowedIntents') || err?.code === 4014) {
      console.warn(
        '[Noobify] Message Content Intent is not enabled in Discord Developer Portal. Retrying without it.'
      );
      activeClient = createBotClient(false);
      await activeClient.login(token);
    } else {
      console.error('[Noobify] Failed to login:', err);
      process.exit(1);
    }
  }
}

start();
