import { SlashCommandBuilder } from 'discord.js';
import { RADIO_STATIONS } from '../config/constants.js';
import { playerManager } from '../services/playerManager.js';
import { resolveQuery } from '../services/resolver.js';
import { buildErrorEmbed, buildNowPlayingPayload } from '../utils/embeds.js';
import { checkSameVoiceChannel } from '../utils/permissions.js';

export const radioCommand = {
  data: new SlashCommandBuilder()
    .setName('radio')
    .setDescription('Tune into 10 built-in 100% free 24/7 live radio stations (Lofi, Synthwave, Phonk, Gaming EDM & more)!')
    .addStringOption((opt) =>
      opt
        .setName('station')
        .setDescription('Pick a 24/7 radio station')
        .setRequired(true)
        .addChoices(
          ...RADIO_STATIONS.map((s) => ({
            name: `${s.emoji} ${s.name} (${s.genre})`,
            value: s.id,
          }))
        )
    ),

  async execute(interaction) {
    const existingPlayer = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, existingPlayer);
    if (!vcCheck.ok) {
      return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], ephemeral: true });
    }

    await interaction.deferReply();
    const stationId = interaction.options.getString('station', true);

    try {
      const resolved = await resolveQuery(`radio:${stationId}`, {
        id: interaction.user.id,
        tag: interaction.member?.displayName || interaction.user.username,
      });

      const player = playerManager.getOrCreate(interaction.guildId);
      await player.connect(vcCheck.voiceChannel, interaction.channelId);
      await player.playTrack(resolved.tracks[0], 0, { announce: false });

      const payload = await buildNowPlayingPayload(player);
      await interaction.editReply(payload);
    } catch (err) {
      await interaction.editReply({ embeds: [buildErrorEmbed(err.message)] });
    }
  },
};
