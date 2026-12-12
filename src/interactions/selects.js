import {
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { db } from '../services/database.js';
import { playerManager } from '../services/playerManager.js';
import { searchCache } from '../commands/search.js';
import { buildErrorEmbed, buildNowPlayingPayload, buildSuccessEmbed } from '../utils/embeds.js';
import { checkSameVoiceChannel } from '../utils/permissions.js';

export async function handleSelectMenuInteraction(interaction) {
  const id = interaction.customId;
  const selected = interaction.values?.[0];
  if (!selected) return;

  // =========================================================================
  // /search PICKER
  // =========================================================================
  if (id.startsWith('search:pick:')) {
    const cacheKey = id.slice('search:pick:'.length);
    const list = searchCache.get(cacheKey);
    if (!list) {
      return interaction.reply({
        embeds: [buildErrorEmbed('Search results expired. Run `/search` again!')],
        ephemeral: true,
      });
    }
    const track = list[Number(selected)];
    if (!track) return;

    const existing = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, existing);
    if (!vcCheck.ok) {
      return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], ephemeral: true });
    }

    await interaction.deferReply();
    const userTag = interaction.member?.displayName || interaction.user.username;
    const player = playerManager.getOrCreate(interaction.guildId);
    await player.connect(vcCheck.voiceChannel, interaction.channelId);
    const wasIdle = !player.current;
    await player.enqueue({ ...track, requestedBy: { id: interaction.user.id, tag: userTag } });

    if (wasIdle) {
      const payload = await buildNowPlayingPayload(player);
      return interaction.editReply(payload);
    }
    return interaction.editReply({
      embeds: [buildSuccessEmbed(`➕ Added **${track.title}** to queue!`)],
    });
  }

  // =========================================================================
  // QUICK AUDIO FILTER DROPDOWN
  // =========================================================================
  if (id === 'select:filter') {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], ephemeral: true });
    if (!player) return interaction.reply({ embeds: [buildErrorEmbed('Noobify is not active.')], ephemeral: true });

    await interaction.deferUpdate();
    try {
      const applied = await player.setFilter(selected);
      await interaction.editReply({
        content: `✅ Filter applied: **${applied.emoji} ${applied.label}** — *${applied.description}*`,
        components: [],
      });
    } catch (err) {
      await interaction.editReply({ content: `⚠️ ${err.message}`, components: [] });
    }
    return;
  }

  // =========================================================================
  // SAVE CURRENTLY PLAYING SONG TO PLAYLIST DROPDOWN
  // =========================================================================
  if (id === 'select:save_current') {
    const player = playerManager.get(interaction.guildId);
    if (!player?.current) {
      return interaction.reply({ embeds: [buildErrorEmbed('Nothing is currently playing.')], ephemeral: true });
    }

    // Open "Create New Playlist with This Song" modal!
    if (selected === 'new_modal') {
      const modal = new ModalBuilder()
        .setCustomId('modal:create_playlist_current')
        .setTitle('Create Playlist with Current Song');

      const nameInput = new TextInputBuilder()
        .setCustomId('playlist_name')
        .setLabel('Playlist Name (name it anything!)')
        .setPlaceholder('e.g. Noobverse Clutch Vibes')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(80);

      const visInput = new TextInputBuilder()
        .setCustomId('playlist_visibility')
        .setLabel('Visibility: type "public" or "private"')
        .setPlaceholder('public')
        .setValue('public')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(10);

      modal.addComponents(
        new ActionRowBuilder().addComponents(nameInput),
        new ActionRowBuilder().addComponents(visInput)
      );

      return interaction.showModal(modal);
    }

    if (selected.startsWith('pl:')) {
      const playlistId = selected.slice(3);
      const pl = db.getPlaylistById(playlistId);
      if (!pl || !db.canAddTracksToPlaylist(pl, interaction.user.id)) {
        return interaction.reply({
          embeds: [buildErrorEmbed('Cannot add to that playlist.')],
          ephemeral: true,
        });
      }
      const userTag = interaction.member?.displayName || interaction.user.username;
      db.addTracksToPlaylist(pl.id, [player.current], interaction.user.id, userTag);
      return interaction.update({
        content: `✅ Saved **${player.current.title}** into ${pl.visibility === 'private' ? '🔒' : '🌐'} **${pl.name}**!`,
        components: [],
      });
    }
  }
}
