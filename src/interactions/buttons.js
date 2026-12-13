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
  buildQueueTrackActionPanel,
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
  // UP-NEXT QUEUE TRACK ACTION PANEL BUTTONS (Play Now, Play Next, Move Up/Down, Remove, Save, Copy Link)
  // =========================================================================
  if (id.startsWith('qtrack:')) {
    const [, action, rawIdx] = id.split(':');
    const idx = Number(rawIdx);
    const player = playerManager.get(interaction.guildId);

    if (!player) {
      return interaction.reply({ embeds: [buildErrorEmbed('Noobify is not active.')], flags: MessageFlags.Ephemeral });
    }

    // Helper to build a playlist picker menu for any customId
    const buildPlaylistPicker = (customId, placeholder, newModalLabel) => {
      const userTag = interaction.member?.displayName || interaction.user.username;
      const liked = db.ensureLikedPlaylist(interaction.guildId, interaction.user.id, userTag);
      const writable = db.searchAccessiblePlaylists(interaction.guildId, interaction.user.id, '', 'add', 22);
      const seen = new Set([liked.id]);
      const options = [
        {
          label: '❤️ Liked Songs (Quick Save)',
          description: 'Your personal private Liked Songs vault',
          value: `pl:${liked.id}`,
        },
      ];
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
        label: newModalLabel,
        description: 'Open a popup to name a brand new Public or Private playlist',
        value: 'new_modal',
      });
      return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(customId)
          .setPlaceholder(truncate(placeholder, 150))
          .addOptions(options.slice(0, 25))
      );
    };

    if (action === 'saveall') {
      const count = player.queue.length + (player.current ? 1 : 0);
      if (count === 0) {
        return interaction.reply({ embeds: [buildErrorEmbed('Queue is empty.')], flags: MessageFlags.Ephemeral });
      }
      const row = buildPlaylistPicker(
        'select:save_all_queue',
        `Save all ${count} tracks to...`,
        '✨ Create New Playlist with Full Queue...'
      );
      return interaction.reply({
        content: `💾 **Save all ${count} tracks (playing + queued) to a playlist:**`,
        components: [row],
        flags: MessageFlags.Ephemeral,
      });
    }

    const track = player.queue[idx];
    if (!track) {
      return interaction.update({
        embeds: [buildErrorEmbed('That song is no longer at that position in the queue.')],
        components: [],
      });
    }

    if (action === 'copylink') {
      const url = track.url || 'No link available';
      return interaction.reply({
        content: `🔗 **${truncate(track.title, 70)}** — click the copy icon below:\n\`\`\`\n${url}\n\`\`\``,
        flags: MessageFlags.Ephemeral,
      });
    }

    if (action === 'save') {
      const row = buildPlaylistPicker(
        `select:save_queue:${idx}`,
        `Save "${truncate(track.title, 40)}" to...`,
        '✨ Create New Playlist with This Song...'
      );
      return interaction.reply({
        content: `➕ **Choose where to save:** \`${truncate(track.title, 70)}\``,
        components: [row],
        flags: MessageFlags.Ephemeral,
      });
    }

    // Queue mutation actions require being in the same VC
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) {
      return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
    }

    if (action === 'playnow') {
      await interaction.deferUpdate();
      const [chosen] = player.queue.splice(idx, 1);
      if (player.current) {
        player.history.unshift(player.current);
        if (player.history.length > 50) player.history.pop();
      }
      await player.playTrack(chosen, 0);
      return interaction.editReply({
        embeds: [buildSuccessEmbed(`▶️ Jumped straight to **${truncate(chosen.title, 70)}**!`)],
        components: [],
      });
    }

    if (action === 'playnext') {
      const [chosen] = player.queue.splice(idx, 1);
      player.queue.unshift(chosen);
      player.hud.refresh().catch(() => {});
      player.notifyRequestChannel();
      return interaction.update(buildQueueTrackActionPanel(player, 0));
    }

    if (action === 'up' && idx > 0) {
      [player.queue[idx - 1], player.queue[idx]] = [player.queue[idx], player.queue[idx - 1]];
      player.hud.refresh().catch(() => {});
      player.notifyRequestChannel();
      return interaction.update(buildQueueTrackActionPanel(player, idx - 1));
    }

    if (action === 'down' && idx < player.queue.length - 1) {
      [player.queue[idx + 1], player.queue[idx]] = [player.queue[idx], player.queue[idx + 1]];
      player.hud.refresh().catch(() => {});
      player.notifyRequestChannel();
      return interaction.update(buildQueueTrackActionPanel(player, idx + 1));
    }

    if (action === 'remove') {
      const [removed] = player.queue.splice(idx, 1);
      player.hud.refresh().catch(() => {});
      player.notifyRequestChannel();
      return interaction.update({
        embeds: [buildSuccessEmbed(`🗑️ Removed **${truncate(removed.title, 70)}** from the queue.`)],
        components: [],
      });
    }
  }

  // =========================================================================
  // NOW PLAYING CONTROLLER BUTTONS
  // =========================================================================
  if (id.startsWith('player:')) {
    const action = id.split(':')[1];
    const player = playerManager.get(interaction.guildId);

    // Copy Link button works for ANY listener
    if (action === 'copylink') {
      if (!player?.current) {
        return interaction.reply({ embeds: [buildErrorEmbed('Nothing is playing right now!')], flags: MessageFlags.Ephemeral });
      }
      const url = player.current.url || 'No link available';
      return interaction.reply({
        content: `🔗 **${truncate(player.current.title, 70)}** — click the copy icon below:\n\`\`\`\n${url}\n\`\`\``,
        flags: MessageFlags.Ephemeral,
      });
    }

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

    if (action === 'voldown') {
      const vol = player.setVolume(player.volume - 15);
      return interaction.reply({
        embeds: [buildSuccessEmbed(`🔉 Volume set to **${vol}%**.`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (action === 'volup') {
      const vol = player.setVolume(player.volume + 15);
      return interaction.reply({
        embeds: [buildSuccessEmbed(`🔊 Volume set to **${vol}%**.`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (action === 'fwd15') {
      if (!player.current || player.current.isLive) {
        return interaction.reply({ embeds: [buildErrorEmbed('Cannot seek inside a live stream.')], flags: MessageFlags.Ephemeral });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const targetSec = Math.floor(player.getCurrentPlaybackMs() / 1000) + 15;
      const landed = await player.seek(targetSec);
      return interaction.editReply({
        embeds: [buildSuccessEmbed(`⏩ Jumped forward +15s (now at \`${Math.floor(landed / 60)}:${String(landed % 60).padStart(2, '0')}\`).`)],
      });
    }

    if (action === 'autoplay') {
      const next = !player.autoplay;
      player.autoplay = next;
      db.updateGuildSettings(interaction.guildId, { autoplay: next ? 1 : 0 });
      player.hud.refresh().catch(() => {});
      return interaction.reply({
        embeds: [buildSuccessEmbed(`♾️ Smart Autoplay is now **${next ? 'ON' : 'OFF'}**.`)],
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
