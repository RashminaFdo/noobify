import { SlashCommandBuilder } from 'discord.js';
import { db } from '../services/database.js';
import { playerManager } from '../services/playerManager.js';
import { buildErrorEmbed, buildNowPlayingPayload, buildSuccessEmbed } from '../utils/embeds.js';
import { checkSameVoiceChannel, hasDjPermissions } from '../utils/permissions.js';

export const nowPlayingCommand = {
  data: new SlashCommandBuilder()
    .setName('nowplaying')
    .setDescription('Display the high-DPI Cyber-Neon Now Playing HUD card & interactive controls.'),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    if (!player || !player.current) {
      return interaction.reply({ embeds: [buildErrorEmbed('Nothing is playing right now.')], ephemeral: true });
    }
    await interaction.deferReply();
    const payload = await buildNowPlayingPayload(player);
    await interaction.editReply(payload);
  },
};

export const pauseCommand = {
  data: new SlashCommandBuilder()
    .setName('pause')
    .setDescription('Pause the currently playing track.'),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], ephemeral: true });
    if (!player?.current) return interaction.reply({ embeds: [buildErrorEmbed('Nothing is playing.')], ephemeral: true });

    player.pause();
    await interaction.reply({ embeds: [buildSuccessEmbed(`⏸️ Paused **${player.current.title}**.`)] });
  },
};

export const resumeCommand = {
  data: new SlashCommandBuilder()
    .setName('resume')
    .setDescription('Resume the paused track.'),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], ephemeral: true });
    if (!player?.current) return interaction.reply({ embeds: [buildErrorEmbed('Nothing is paused.')], ephemeral: true });

    player.resume();
    await interaction.reply({ embeds: [buildSuccessEmbed(`▶️ Resumed **${player.current.title}**.`)] });
  },
};

export const skipCommand = {
  data: new SlashCommandBuilder()
    .setName('skip')
    .setDescription('Skip the current song (or jump directly to a queue position).')
    .addIntegerOption((opt) =>
      opt.setName('to').setDescription('Optional queue track number to jump to').setMinValue(1)
    ),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], ephemeral: true });
    if (!player?.current) return interaction.reply({ embeds: [buildErrorEmbed('Nothing is playing.')], ephemeral: true });

    const toPos = interaction.options.getInteger('to');
    const settings = db.getGuildSettings(interaction.guildId);

    // Optional fair Vote-Skip when enabled & 3+ listeners in VC (unless DJ/Admin/Requester)
    if (settings.vote_skip_enabled && !hasDjPermissions(interaction, player.current)) {
      const humans = vcCheck.voiceChannel.members.filter((m) => !m.user.bot).size;
      const needed = Math.ceil(humans / 2);
      if (humans >= 3) {
        player.voteSkipSet.add(interaction.user.id);
        if (player.voteSkipSet.size < needed) {
          return interaction.reply({
            embeds: [
              buildSuccessEmbed(
                `🗳️ Vote-skip registered (**${player.voteSkipSet.size}/${needed}** votes needed to skip **${player.current.title}**).`
              ),
            ],
          });
        }
      }
    }

    await interaction.deferReply();
    const skipped = await player.skip(toPos);
    await interaction.editReply({
      embeds: [
        buildSuccessEmbed(
          `⏭️ Skipped **${skipped?.title || 'current track'}**${toPos ? ` and jumped to #${toPos}` : ''}.`
        ),
      ],
    });
  },
};

export const previousCommand = {
  data: new SlashCommandBuilder()
    .setName('previous')
    .setDescription('Go back and play the previous track from your listening history!'),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], ephemeral: true });
    if (!player || player.history.length === 0) {
      return interaction.reply({ embeds: [buildErrorEmbed('No previous tracks in history yet.')], ephemeral: true });
    }

    await interaction.deferReply();
    const track = await player.previous();
    await interaction.editReply({ embeds: [buildSuccessEmbed(`⏮️ Back to **${track.title}**.`)] });
  },
};

export const replayCommand = {
  data: new SlashCommandBuilder()
    .setName('replay')
    .setDescription('Restart the currently playing song from 0:00.'),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], ephemeral: true });
    if (!player?.current) return interaction.reply({ embeds: [buildErrorEmbed('Nothing is playing.')], ephemeral: true });

    await interaction.deferReply();
    await player.seek(0);
    await interaction.editReply({ embeds: [buildSuccessEmbed(`🔄 Replaying **${player.current.title}** from \`0:00\`.`)] });
  },
};

export const stopCommand = {
  data: new SlashCommandBuilder()
    .setName('stop')
    .setDescription('Stop playback and clear the queue (stays in VC if 24/7 mode is ON).'),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], ephemeral: true });
    if (!player) return interaction.reply({ embeds: [buildErrorEmbed('Noobify is not active.')], ephemeral: true });

    if (player.mode247) {
      player.stopPlaybackOnly();
      return interaction.reply({
        embeds: [buildSuccessEmbed('⏹️ Stopped playback & cleared queue. Staying in voice channel because **24/7 Mode is ON**!')],
      });
    }

    playerManager.destroy(interaction.guildId);
    await interaction.reply({ embeds: [buildSuccessEmbed('⏹️ Stopped playback, cleared queue, and left the voice channel.')] });
  },
};
