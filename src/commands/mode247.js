import { SlashCommandBuilder, MessageFlags } from 'discord.js';
import { BRAND } from '../config/constants.js';
import { db } from '../services/database.js';
import { playerManager } from '../services/playerManager.js';
import { buildErrorEmbed, buildInfoEmbed, buildSuccessEmbed } from '../utils/embeds.js';
import { getMemberVoiceChannel } from '../utils/permissions.js';
import { truncate } from '../utils/time.js';

export const mode247Command = {
  data: new SlashCommandBuilder()
    .setName('247')
    .setDescription('100% Free 24/7 Mode — stay in the Discord call even when everyone leaves + auto-rejoin!')
    .addStringOption((opt) =>
      opt
        .setName('mode')
        .setDescription('Turn 24/7 mode On, Off, or check Status')
        .addChoices(
          { name: '🌙 Enable 24/7 Stay-In-Call', value: 'on' },
          { name: '⚪ Disable 24/7 Mode', value: 'off' },
          { name: '📊 Check 24/7 Status', value: 'status' }
        )
    )
    .addStringOption((opt) =>
      opt
        .setName('fallback_playlist')
        .setDescription('Optional playlist to auto-play gently when the queue is empty in 24/7 mode')
        .setAutocomplete(true)
    ),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused();
    const list = db.searchAccessiblePlaylists(interaction.guildId, interaction.user.id, focused, 'view', 20);
    await interaction
      .respond(
        list.map((p) => ({
          name: truncate(`${p.visibility === 'private' ? '🔒' : '🌐'} ${p.name} (${p.track_count} tracks)`, 100),
          value: p.id,
        }))
      )
      .catch(() => {});
  },

  async execute(interaction) {
    const mode = interaction.options.getString('mode');
    const fallbackInput = interaction.options.getString('fallback_playlist');
    const settings = db.getGuildSettings(interaction.guildId);

    if (mode === 'status') {
      const fb = settings.fallback_playlist_id ? db.getPlaylistById(settings.fallback_playlist_id) : null;
      const embed = buildInfoEmbed(
        '🌙 Noobify 24/7 Always-On Status',
        `• **Status:** ${settings.mode_247 ? '🟢 **ENABLED (24/7 Active)**' : '⚪ Disabled'}\n` +
          `• **Pinned Voice Channel:** ${settings.voice_channel_id_247 ? `<#${settings.voice_channel_id_247}>` : 'None'}\n` +
          `• **Fallback Idle Playlist:** ${fb ? `💿 **${fb.name}** (${fb.track_count} tracks)` : 'None (silent standby when queue finishes)'}\n` +
          `• **Auto-Rejoin on Bot Restart:** ${settings.mode_247 ? '✅ Enabled' : '❌ Off'}`,
        BRAND.COLORS.CYAN
      );
      return interaction.reply({ embeds: [embed] });
    }

    const player = playerManager.getOrCreate(interaction.guildId);
    const enable = mode ? mode === 'on' : !player.mode247;

    if (!enable) {
      player.set247(false, null, null, null);
      return interaction.reply({
        embeds: [buildSuccessEmbed('⚪ **24/7 Mode Disabled.** Noobify will now leave automatically when the voice channel is empty.')],
      });
    }

    const vc = getMemberVoiceChannel(interaction);
    if (!vc && !player.voiceChannelId) {
      return interaction.reply({
        embeds: [buildErrorEmbed('Join the voice channel you want Noobify to stay in 24/7 first!')],
        flags: MessageFlags.Ephemeral,
      });
    }

    let fallbackId;
    let fallbackName = null;
    if (fallbackInput) {
      const pl = db.resolveAccessiblePlaylist(interaction.guildId, interaction.user.id, fallbackInput);
      if (pl) {
        fallbackId = pl.id;
        fallbackName = pl.name;
      }
    }

    await interaction.deferReply();
    try {
      if (vc) {
        await player.connect(vc, interaction.channelId);
      }
      player.set247(true, vc?.id || player.voiceChannelId, interaction.channelId, fallbackId);
      await interaction.editReply({
        embeds: [
          buildSuccessEmbed(
            `🌙 **24/7 Mode ENABLED** in <#${vc?.id || player.voiceChannelId}>!\n` +
              `Noobify will stay in the call even when everyone leaves and auto-rejoin after restarts — **100% Free Forever**.` +
              (fallbackName ? `\n💿 Fallback Idle Playlist: **${fallbackName}**` : '')
          ),
        ],
      });
    } catch (err) {
      await interaction.editReply({ embeds: [buildErrorEmbed(err.message)] });
    }
  },
};
