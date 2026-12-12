import {
  ActionRowBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
} from 'discord.js';
import { FILTER_LIST } from '../config/constants.js';
import { db } from '../services/database.js';
import { playerManager } from '../services/playerManager.js';
import { liveLyricsController } from '../services/liveLyricsController.js';
import {
  buildErrorEmbed,
  buildPlayerControlRows,
  buildPlaylistActionRows,
  buildPlaylistViewEmbed,
  buildSuccessEmbed,
} from '../utils/embeds.js';
import { buildQueuePayload } from '../commands/queue.js';
import { checkSameVoiceChannel } from '../utils/permissions.js';
import { truncate } from '../utils/time.js';

export async function handleButtonInteraction(interaction) {
  const id = interaction.customId;

  // =========================================================================
  // LIVE LYRICS STOP BUTTON
  // =========================================================================
  if (id.startsWith('lyrics:stop:')) {
    const guildId = id.split(':')[2];
    liveLyricsController.stop(guildId, 'Live Lyrics stopped by listener.');
    return interaction.reply({ embeds: [buildSuccessEmbed('⏹️ Stopped Live Synced Lyrics.')], flags: MessageFlags.Ephemeral });
  }

  // =========================================================================
  // QUEUE PAGINATION & CLEAR BUTTONS
  // =========================================================================
  if (id.startsWith('queue:page:')) {
    const page = Number(id.split(':')[2] || 1);
    const player = playerManager.get(interaction.guildId);
    if (!player) return interaction.reply({ embeds: [buildErrorEmbed('Queue is empty.')], flags: MessageFlags.Ephemeral });
    return interaction.update(buildQueuePayload(player, page));
  }

  if (id === 'queue:clear') {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
    if (!player) return interaction.reply({ embeds: [buildErrorEmbed('Queue is empty.')], flags: MessageFlags.Ephemeral });
    player.queue = [];
    player.notifyRequestChannel();
    return interaction.update(buildQueuePayload(player, 1));
  }

  // =========================================================================
  // PLAYLIST VIEW ACTION BUTTONS (Play, Shuffle Play, Add Current, Like, Page)
  // =========================================================================
  if (id.startsWith('pl:')) {
    const [, action, playlistId, extra] = id.split(':');
    const pl = db.getPlaylistById(playlistId);
    if (!pl || !db.canViewPlaylist(pl, interaction.user.id)) {
      return interaction.reply({
        embeds: [buildErrorEmbed('This playlist no longer exists or is Private.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (action === 'page') {
      const page = Number(extra || 1);
      const tracks = db.getPlaylistTracks(pl.id);
      const { embed, safePage, totalPages } = buildPlaylistViewEmbed(pl, tracks, page);
      return interaction.update({
        embeds: [embed],
        components: buildPlaylistActionRows(pl, safePage, totalPages),
      });
    }

    if (action === 'like') {
      const res = db.togglePlaylistLike(pl.id, interaction.user.id);
      const refreshed = db.getPlaylistById(pl.id);
      const tracks = db.getPlaylistTracks(pl.id);
      const { embed, safePage, totalPages } = buildPlaylistViewEmbed(refreshed, tracks, 1);
      await interaction.update({
        embeds: [embed],
        components: buildPlaylistActionRows(refreshed, safePage, totalPages),
      });
      return interaction.followUp({
        embeds: [buildSuccessEmbed(res.liked ? `❤️ Liked **${pl.name}**!` : `💔 Removed like from **${pl.name}**.`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (action === 'addcur') {
      const player = playerManager.get(interaction.guildId);
      if (!player?.current) {
        return interaction.reply({ embeds: [buildErrorEmbed('Nothing is playing right now!')], flags: MessageFlags.Ephemeral });
      }
      if (!db.canAddTracksToPlaylist(pl, interaction.user.id)) {
        return interaction.reply({
          embeds: [buildErrorEmbed(`**${pl.name}** is read-only. Only **${pl.owner_tag}** can add tracks to it.`)],
          flags: MessageFlags.Ephemeral,
        });
      }
      const userTag = interaction.member?.displayName || interaction.user.username;
      db.addTracksToPlaylist(pl.id, [player.current], interaction.user.id, userTag);
      return interaction.reply({
        embeds: [buildSuccessEmbed(`➕ Added **${player.current.title}** to **${pl.name}**!`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (action === 'play') {
      const existing = playerManager.get(interaction.guildId);
      const vcCheck = checkSameVoiceChannel(interaction, existing);
      if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });

      const rows = db.getPlaylistTracks(pl.id);
      if (rows.length === 0) {
        return interaction.reply({ embeds: [buildErrorEmbed(`**${pl.name}** is empty!`)], flags: MessageFlags.Ephemeral });
      }

      await interaction.deferReply({ flags: (pl.visibility === 'private') ? MessageFlags.Ephemeral : undefined });
      const shuffle = extra === 'shuffle';
      db.incrementPlaylistPlayCount(pl.id);
      const userTag = interaction.member?.displayName || interaction.user.username;
      const tracks = rows.map((r) => ({
        title: r.title,
        artist: r.artist,
        durationSec: r.duration_sec,
        url: r.url,
        streamQuery: r.stream_query,
        thumbnail: r.thumbnail,
        source: r.source,
        requestedBy: { id: interaction.user.id, tag: userTag },
      }));

      const player = playerManager.getOrCreate(interaction.guildId);
      await player.connect(vcCheck.voiceChannel, interaction.channelId);
      await player.enqueue(tracks, { shuffle });

      return interaction.editReply({
        embeds: [
          buildSuccessEmbed(`▶️ Queued **${tracks.length}** tracks from **${pl.name}**${shuffle ? ' (Shuffled)' : ''}!`),
        ],
      });
    }
  }

  // =========================================================================
  // NOW PLAYING CONTROLLER BUTTONS
  // =========================================================================
  if (id.startsWith('player:')) {
    const action = id.split(':')[1];
    const player = playerManager.get(interaction.guildId);

    // Save to Playlist button works for ANY listener (doesn't require VC control)
    if (action === 'save') {
      if (!player?.current) {
        return interaction.reply({ embeds: [buildErrorEmbed('Nothing is playing right now!')], flags: MessageFlags.Ephemeral });
      }
      const userTag = interaction.member?.displayName || interaction.user.username;
      const liked = db.ensureLikedPlaylist(interaction.guildId, interaction.user.id, userTag);
      const writable = db.searchAccessiblePlaylists(interaction.guildId, interaction.user.id, '', 'add', 22);

      const seen = new Set();
      const options = [];
      options.push({
        label: '❤️ Liked Songs (Quick Save)',
        description: 'Your personal private Liked Songs vault',
        value: `pl:${liked.id}`,
      });
      seen.add(liked.id);

      for (const p of writable) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        const icon = p.visibility === 'private' ? '🔒' : '🌐';
        options.push({
          label: truncate(`${icon} ${p.name}`, 100),
          description: truncate(`${p.track_count} songs • by ${p.owner_tag}`, 100),
          value: `pl:${p.id}`,
        });
      }

      options.push({
        label: '✨ Create New Playlist with This Song...',
        description: 'Open a popup to name a brand new Public or Private playlist',
        value: 'new_modal',
      });

      const menu = new StringSelectMenuBuilder()
        .setCustomId('select:save_current')
        .setPlaceholder(`Save "${truncate(player.current.title, 40)}" to...`)
        .addOptions(options.slice(0, 25));

      return interaction.reply({
        content: `➕ **Choose where to save:** \`${truncate(player.current.title, 70)}\``,
        components: [new ActionRowBuilder().addComponents(menu)],
        flags: MessageFlags.Ephemeral,
      });
    }

    // Live Lyrics button
    if (action === 'lyrics') {
      if (!player?.current) {
        return interaction.reply({ embeds: [buildErrorEmbed('Nothing is playing right now!')], flags: MessageFlags.Ephemeral });
      }
      await interaction.deferReply();
      try {
        await liveLyricsController.start(player, interaction);
      } catch (err) {
        await interaction.editReply({ embeds: [buildErrorEmbed(err.message)] });
      }
      return;
    }

    // Filters dropdown button
    if (action === 'filters') {
      const vcCheck = checkSameVoiceChannel(interaction, player);
      if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });

      const menu = new StringSelectMenuBuilder()
        .setCustomId('select:filter')
        .setPlaceholder('🎛️ Select a Real-Time Studio Audio Filter...')
        .addOptions(
          FILTER_LIST.map((f) => ({
            label: `${f.label}`,
            description: truncate(f.description, 100),
            value: f.key,
            emoji: f.emoji,
            default: player?.filterKey === f.key,
          }))
        );

      return interaction.reply({
        content: '🎛️ **Apply a live FFmpeg audio filter mid-song (100% Free!):**',
        components: [new ActionRowBuilder().addComponents(menu)],
        flags: MessageFlags.Ephemeral,
      });
    }

    // Voice-controlled buttons
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
    if (!player) return interaction.reply({ embeds: [buildErrorEmbed('Noobify is not active.')], flags: MessageFlags.Ephemeral });

    if (action === 'toggle') {
      const paused = player.togglePause();
      await interaction.message.edit({ components: buildPlayerControlRows(player) }).catch(() => {});
      return interaction.reply({
        embeds: [buildSuccessEmbed(paused ? '⏸️ Playback paused.' : '▶️ Playback resumed.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (action === 'skip') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const skipped = await player.skip();
      return interaction.editReply({
        embeds: [buildSuccessEmbed(`⏭️ Skipped **${skipped?.title || 'track'}**.`)],
      });
    }

    if (action === 'prev') {
      if (player.history.length === 0) {
        return interaction.reply({ embeds: [buildErrorEmbed('No previous track in history.')], flags: MessageFlags.Ephemeral });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const prev = await player.previous();
      return interaction.editReply({ embeds: [buildSuccessEmbed(`⏮️ Playing previous: **${prev.title}**.`)] });
    }

    if (action === 'stop') {
      if (player.mode247) {
        player.stopPlaybackOnly();
        return interaction.reply({
          embeds: [buildSuccessEmbed('⏹️ Stopped playback (staying in VC because 24/7 is ON).')],
          flags: MessageFlags.Ephemeral,
        });
      }
      playerManager.destroy(interaction.guildId);
      return interaction.reply({ embeds: [buildSuccessEmbed('⏹️ Stopped playback and left VC.')], flags: MessageFlags.Ephemeral });
    }

    if (action === 'loop') {
      const next = player.cycleLoop();
      await interaction.message.edit({ components: buildPlayerControlRows(player) }).catch(() => {});
      return interaction.reply({
        embeds: [buildSuccessEmbed(`🔁 Loop mode: **${next.toUpperCase()}**`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (action === 'shuffle') {
      player.shuffleQueue();
      return interaction.reply({
        embeds: [buildSuccessEmbed(`🔀 Shuffled **${player.queue.length}** queued tracks!`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (action === '247') {
      const enabled = player.set247(!player.mode247, vcCheck.voiceChannel.id, interaction.channelId);
      await interaction.message.edit({ components: buildPlayerControlRows(player) }).catch(() => {});
      return interaction.reply({
        embeds: [
          buildSuccessEmbed(
            enabled
              ? `🌙 **24/7 Mode ON** in <#${vcCheck.voiceChannel.id}> — Noobify will stay even if everyone leaves!`
              : '⚪ **24/7 Mode OFF**.'
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}
