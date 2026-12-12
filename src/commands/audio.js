import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { FILTER_LIST } from '../config/constants.js';
import { playerManager } from '../services/playerManager.js';
import { buildErrorEmbed, buildSuccessEmbed } from '../utils/embeds.js';
import { checkSameVoiceChannel } from '../utils/permissions.js';
import { formatDuration, parseSeekInput } from '../utils/time.js';

export const volumeCommand = {
  data: new SlashCommandBuilder()
    .setName('volume')
    .setDescription('Adjust playback volume from 0% to 200% (100% Free!).')
    .addIntegerOption((opt) =>
      opt.setName('level').setDescription('Volume percentage (0–200)').setRequired(true).setMinValue(0).setMaxValue(200)
    ),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
    if (!player) return interaction.reply({ embeds: [buildErrorEmbed('Noobify is not playing anything.')], flags: MessageFlags.Ephemeral });

    const level = interaction.options.getInteger('level', true);
    const applied = player.setVolume(level);
    const emoji = applied === 0 ? '🔇' : applied < 50 ? '🔈' : applied <= 110 ? '🔉' : '🔊';
    await interaction.reply({
      embeds: [buildSuccessEmbed(`${emoji} Volume set to **${applied}%**.`)],
      flags: MessageFlags.Ephemeral,
    });
  },
};

export const seekCommand = {
  data: new SlashCommandBuilder()
    .setName('seek')
    .setDescription('Jump to any timestamp in the current song (e.g. 1:30, 90, +15, -15).')
    .addStringOption((opt) =>
      opt.setName('time').setDescription('Target time (mm:ss, seconds, or relative +15 / -15)').setRequired(true)
    ),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
    if (!player?.current) return interaction.reply({ embeds: [buildErrorEmbed('Nothing is playing.')], flags: MessageFlags.Ephemeral });

    const raw = interaction.options.getString('time', true);
    const curSec = Math.floor(player.getCurrentPlaybackMs() / 1000);
    const targetSec = parseSeekInput(raw, curSec);

    if (targetSec === null) {
      return interaction.reply({
        embeds: [buildErrorEmbed('Invalid time format! Try `1:30`, `90`, `+15`, or `-15`.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const landed = await player.seek(targetSec);
      await interaction.editReply({
        embeds: [buildSuccessEmbed(`⏩ Seeked **${player.current.title}** to \`${formatDuration(landed)}\`.`)],
      });
    } catch (err) {
      await interaction.editReply({ embeds: [buildErrorEmbed(err.message)] });
    }
  },
};

export const filterCommand = {
  data: new SlashCommandBuilder()
    .setName('filter')
    .setDescription('Apply 18 real-time studio FFmpeg audio filters seamlessly mid-song without interrupting playback!')
    .addStringOption((opt) =>
      opt
        .setName('preset')
        .setDescription('Choose an audio filter preset')
        .setRequired(true)
        .addChoices(
          ...FILTER_LIST.map((f) => ({
            name: `${f.emoji} ${f.label}`,
            value: f.key,
          }))
        )
    ),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
    if (!player) return interaction.reply({ embeds: [buildErrorEmbed('Noobify is not active in a voice channel.')], flags: MessageFlags.Ephemeral });

    const preset = interaction.options.getString('preset', true);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const applied = await player.setFilter(preset);
      await interaction.editReply({
        embeds: [
          buildSuccessEmbed(
            `🎛️ Seamlessly morphed audio to **${applied.emoji} ${applied.label}**!\n*${applied.description}*`
          ),
        ],
      });
    } catch (err) {
      await interaction.editReply({ embeds: [buildErrorEmbed(err.message)] });
    }
  },
};
