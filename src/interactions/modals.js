import { MessageFlags } from 'discord.js';
import { db } from '../services/database.js';
import { playerManager } from '../services/playerManager.js';
import { buildErrorEmbed, buildSuccessEmbed } from '../utils/embeds.js';

export async function handleModalInteraction(interaction) {
  if (interaction.customId === 'modal:create_playlist_current') {
    const player = playerManager.get(interaction.guildId);
    if (!player?.current) {
      return interaction.reply({ embeds: [buildErrorEmbed('Nothing is playing right now.')], flags: MessageFlags.Ephemeral });
    }

    const name = interaction.fields.getTextInputValue('playlist_name').trim();
    const rawVis = interaction.fields.getTextInputValue('playlist_visibility').trim().toLowerCase();
    const visibility = rawVis === 'private' ? 'private' : 'public';
    const userTag = interaction.member?.displayName || interaction.user.username;

    try {
      const pl = db.createPlaylist({
        guildId: interaction.guildId,
        ownerId: interaction.user.id,
        ownerTag: userTag,
        name,
        visibility,
        coverUrl: player.current.thumbnail || null,
      });
      db.addTracksToPlaylist(pl.id, [player.current], interaction.user.id, userTag);

      return interaction.reply({
        embeds: [
          buildSuccessEmbed(
            `💿 Created ${visibility === 'private' ? '🔒 **Private**' : '🌐 **Public**'} playlist **${pl.name}** and added **${player.current.title}**!`
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    } catch (err) {
      return interaction.reply({ embeds: [buildErrorEmbed(err.message)], flags: MessageFlags.Ephemeral });
    }
  }

  if (interaction.customId.startsWith('modal:create_playlist_queue:')) {
    const player = playerManager.get(interaction.guildId);
    if (!player) {
      return interaction.reply({ embeds: [buildErrorEmbed('Noobify is not active.')], flags: MessageFlags.Ephemeral });
    }
    const target = interaction.customId.slice('modal:create_playlist_queue:'.length);
    const tracks =
      target === 'all'
        ? [player.current, ...player.queue].filter(Boolean)
        : player.queue[Number(target)]
          ? [player.queue[Number(target)]]
          : [];

    if (tracks.length === 0) {
      return interaction.reply({ embeds: [buildErrorEmbed('No tracks left to save.')], flags: MessageFlags.Ephemeral });
    }

    const name = interaction.fields.getTextInputValue('playlist_name').trim();
    const rawVis = interaction.fields.getTextInputValue('playlist_visibility').trim().toLowerCase();
    const visibility = rawVis === 'private' ? 'private' : 'public';
    const userTag = interaction.member?.displayName || interaction.user.username;

    try {
      const pl = db.createPlaylist({
        guildId: interaction.guildId,
        ownerId: interaction.user.id,
        ownerTag: userTag,
        name,
        visibility,
        coverUrl: tracks[0]?.thumbnail || null,
      });
      db.addTracksToPlaylist(pl.id, tracks, interaction.user.id, userTag);

      return interaction.reply({
        embeds: [
          buildSuccessEmbed(
            `💿 Created ${visibility === 'private' ? '🔒 **Private**' : '🌐 **Public**'} playlist **${pl.name}** with **${tracks.length}** ${tracks.length === 1 ? 'song' : 'songs'}!`
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    } catch (err) {
      return interaction.reply({ embeds: [buildErrorEmbed(err.message)], flags: MessageFlags.Ephemeral });
    }
  }
}
