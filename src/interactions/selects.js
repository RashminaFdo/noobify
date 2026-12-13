import {
  ActionRowBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { FILTER_LIST } from '../config/constants.js';
import { db } from '../services/database.js';
import { playerManager } from '../services/playerManager.js';
import { searchCache } from '../commands/search.js';
import { buildErrorEmbed, buildQueueTrackActionPanel, buildSuccessEmbed } from '../utils/embeds.js';
import { checkSameVoiceChannel } from '../utils/permissions.js';
import { truncate } from '../utils/time.js';

export async function handleSelectMenuInteraction(interaction) {
  const id = interaction.customId;
  const selected = interaction.values?.[0];
  if (!selected) return;

  // =========================================================================
  // /search PICKER (Replies ephemerally & cleans up picker message — zero HUD duplicates!)
  // =========================================================================
  if (id.startsWith('search:pick:')) {
    const cacheKey = id.slice('search:pick:'.length);
    const list = searchCache.get(cacheKey);
    if (!list) {
      return interaction.reply({
        embeds: [buildErrorEmbed('Search results expired. Run `/search` again!')],
        flags: MessageFlags.Ephemeral,
      });
    }
    const track = list[Number(selected)];
    if (!track) return;

    const existing = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, existing);
    if (!vcCheck.ok) {
      return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const userTag = interaction.member?.displayName || interaction.user.username;
    const player = playerManager.getOrCreate(interaction.guildId);
    await player.connect(vcCheck.voiceChannel, interaction.channelId);
    await player.enqueue({ ...track, requestedBy: { id: interaction.user.id, tag: userTag } });

    // Clean up the search picker message so chat stays tidy
    interaction.message.delete().catch(() => {});

    return interaction.editReply({
      embeds: [
        buildSuccessEmbed(
          `🎵 Queued **${truncate(track.title, 64)}** — Live Player HUD is active in <#${vcCheck.voiceChannel.id}>!`
        ),
      ],
    });
  }

  // =========================================================================
  // QUICK AUDIO FILTER DROPDOWN (Seamless hot-swap + keeps dropdown open for rapid switching!)
  // =========================================================================
  if (id === 'select:filter') {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) {
      return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
    }
    if (!player) {
      return interaction.reply({ embeds: [buildErrorEmbed('Noobify is not active.')], flags: MessageFlags.Ephemeral });
    }

    await interaction.deferUpdate();
    try {
      const applied = await player.setFilter(selected);
      const updatedMenu = new StringSelectMenuBuilder()
        .setCustomId('select:filter')
        .setPlaceholder(`🎛️ Active: ${applied.emoji} ${applied.label} — pick another anytime!`)
        .addOptions(
          FILTER_LIST.map((f) => ({
            label: f.label,
            description: truncate(f.description, 100),
            value: f.key,
            emoji: f.emoji,
            default: applied.key === f.key,
          }))
        );

      await interaction.editReply({
        content: `✅ **Seamlessly morphed audio to ${applied.emoji} ${applied.label}** — *${applied.description}*\n*(Switch filters again anytime without interrupting the song!)*`,
        components: [new ActionRowBuilder().addComponents(updatedMenu)],
      });
    } catch (err) {
      await interaction.editReply({ content: `⚠️ ${err.message}`, components: [] });
    }
    return;
  }

  // =========================================================================
  // HUD UP-NEXT QUEUE DROPDOWN (Opens ephemeral Rearrange / Play / Save panel!)
  // =========================================================================
  if (id === 'select:hud_queue') {
    const player = playerManager.get(interaction.guildId);
    const idx = Number(selected);
    if (!player || !player.queue[idx]) {
      return interaction.reply({
        embeds: [buildErrorEmbed('That song is no longer in the queue.')],
        flags: MessageFlags.Ephemeral,
      });
    }
    return interaction.reply({
      ...buildQueueTrackActionPanel(player, idx),
      flags: MessageFlags.Ephemeral,
    });
  }

  // =========================================================================
  // SAVE SPECIFIC QUEUED SONG OR FULL QUEUE TO PLAYLIST
  // =========================================================================
  if (id.startsWith('select:save_queue:') || id === 'select:save_all_queue') {
    const player = playerManager.get(interaction.guildId);
    if (!player) {
      return interaction.reply({ embeds: [buildErrorEmbed('Noobify is not active.')], flags: MessageFlags.Ephemeral });
    }
    const isAll = id === 'select:save_all_queue';
    const qIdx = isAll ? null : Number(id.slice('select:save_queue:'.length));
    const tracksToSave = isAll
      ? [player.current, ...player.queue].filter(Boolean)
      : player.queue[qIdx]
        ? [player.queue[qIdx]]
        : [];

    if (tracksToSave.length === 0) {
      return interaction.reply({
        embeds: [buildErrorEmbed('That song is no longer in the queue.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (selected === 'new_modal') {
      const modal = new ModalBuilder()
        .setCustomId(`modal:create_playlist_queue:${isAll ? 'all' : qIdx}`)
        .setTitle(isAll ? `Save ${tracksToSave.length} Songs as Playlist` : 'Create Playlist with Queued Song');

      const nameInput = new TextInputBuilder()
        .setCustomId('playlist_name')
        .setLabel('Playlist Name (name it anything!)')
        .setPlaceholder('e.g. Noobverse Late Night Mix')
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
          flags: MessageFlags.Ephemeral,
        });
      }
      const userTag = interaction.member?.displayName || interaction.user.username;
      db.addTracksToPlaylist(pl.id, tracksToSave, interaction.user.id, userTag);
      const label = isAll ? `**${tracksToSave.length} tracks**` : `**${tracksToSave[0].title}**`;
      return interaction.update({
        content: `✅ Saved ${label} into ${pl.visibility === 'private' ? '🔒' : '🌐'} **${pl.name}**!`,
        components: [],
      });
    }
  }

  // =========================================================================
  // SAVE CURRENTLY PLAYING SONG TO PLAYLIST DROPDOWN
  // =========================================================================
  if (id === 'select:save_current') {
    const player = playerManager.get(interaction.guildId);
    if (!player?.current) {
      return interaction.reply({ embeds: [buildErrorEmbed('Nothing is currently playing.')], flags: MessageFlags.Ephemeral });
    }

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
          flags: MessageFlags.Ephemeral,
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
