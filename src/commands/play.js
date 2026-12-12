import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { AUDIO_FILTERS, BRAND, FILTER_LIST, SOURCE_BADGES } from '../config/constants.js';
import { db } from '../services/database.js';
import { playerManager } from '../services/playerManager.js';
import { resolveQuery, searchTracks } from '../services/resolver.js';
import { buildErrorEmbed, buildInfoEmbed, buildSuccessEmbed } from '../utils/embeds.js';
import { checkSameVoiceChannel } from '../utils/permissions.js';
import { formatDuration, truncate } from '../utils/time.js';

export const playCommand = {
  data: new SlashCommandBuilder()
    .setName('play')
    .setDescription('Play music from any link (YouTube, YT Mix, Spotify, Apple, Deezer, SoundCloud) or any word!')
    .addStringOption((opt) =>
      opt
        .setName('query')
        .setDescription('Song name, lyrics, or any music/playlist URL')
        .setRequired(true)
        .setAutocomplete(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('filter')
        .setDescription('Optional real-time studio audio filter to apply')
        .addChoices(
          ...FILTER_LIST.slice(0, 18).map((f) => ({
            name: `${f.emoji} ${f.label}`,
            value: f.key,
          }))
        )
    )
    .addBooleanOption((opt) =>
      opt.setName('next').setDescription('Insert at the front of the queue (Play Next)')
    )
    .addBooleanOption((opt) =>
      opt.setName('shuffle').setDescription('Shuffle tracks if adding a playlist or mix')
    ),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused().trim();
    if (!focused || focused.length < 2) {
      const playlists = db.searchAccessiblePlaylists(interaction.guildId, interaction.user.id, '', 'view', 6);
      const choices = playlists.map((p) => ({
        name: truncate(`💿 Playlist: ${p.name} (${p.visibility === 'private' ? '🔒' : '🌐'} ${p.track_count} tracks)`, 100),
        value: `playlist:${p.id}`,
      }));
      return interaction.respond(choices).catch(() => {});
    }

    if (/^https?:\/\//i.test(focused)) {
      return interaction.respond([{ name: truncate(`🔗 Play URL: ${focused}`, 100), value: focused.slice(0, 100) }]).catch(() => {});
    }

    try {
      const [tracks, playlists] = await Promise.all([
        searchTracks(focused, 6),
        Promise.resolve(db.searchAccessiblePlaylists(interaction.guildId, interaction.user.id, focused, 'view', 3)),
      ]);

      const choices = [
        ...playlists.map((p) => ({
          name: truncate(`💿 Playlist: ${p.name} (${p.track_count} tracks)`, 100),
          value: `playlist:${p.id}`,
        })),
        ...tracks.map((t) => ({
          name: truncate(`🎵 ${t.title} — ${t.artist || 'YouTube'} [${formatDuration(t.durationSec)}]`, 100),
          value: t.url.slice(0, 100),
        })),
      ].slice(0, 10);

      await interaction.respond(choices).catch(() => {});
    } catch {
      await interaction.respond([]).catch(() => {});
    }
  },

  async execute(interaction) {
    const existingPlayer = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, existingPlayer);
    if (!vcCheck.ok) {
      return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const rawQuery = interaction.options.getString('query', true).trim();
    const filterKey = interaction.options.getString('filter');
    const playNext = interaction.options.getBoolean('next') || false;
    const shuffle = interaction.options.getBoolean('shuffle') || false;

    const requestedBy = {
      id: interaction.user.id,
      tag: interaction.member?.displayName || interaction.user.username,
    };

    try {
      let tracks = [];
      let isPlaylist = false;
      let playlistName = null;
      let source = 'youtube';

      // Support selecting a Noobify saved playlist straight from /play autocomplete!
      if (rawQuery.startsWith('playlist:')) {
        const pid = rawQuery.slice('playlist:'.length);
        const pl = db.getPlaylistById(pid);
        if (!pl || !db.canViewPlaylist(pl, interaction.user.id)) {
          return interaction.editReply({ embeds: [buildErrorEmbed('Playlist not found or is private.')] });
        }
        const rows = db.getPlaylistTracks(pl.id);
        if (rows.length === 0) {
          return interaction.editReply({ embeds: [buildErrorEmbed(`Playlist **${pl.name}** is empty!`)] });
        }
        db.incrementPlaylistPlayCount(pl.id);
        tracks = rows.map((r) => ({
          title: r.title,
          artist: r.artist,
          durationSec: r.duration_sec,
          url: r.url,
          streamQuery: r.stream_query,
          thumbnail: r.thumbnail,
          source: r.source,
          requestedBy,
        }));
        isPlaylist = true;
        playlistName = pl.name;
        source = 'other';
      } else {
        const resolved = await resolveQuery(rawQuery, requestedBy);
        tracks = resolved.tracks;
        isPlaylist = resolved.isPlaylist;
        playlistName = resolved.playlistName;
        source = resolved.source;
      }

      const player = playerManager.getOrCreate(interaction.guildId);
      await player.connect(vcCheck.voiceChannel, interaction.channelId);

      if (filterKey && AUDIO_FILTERS[filterKey]) {
        await player.setFilter(filterKey);
      }

      const wasIdle = !player.current;
      await player.enqueue(tracks, { playNext, shuffle });

      if (wasIdle && tracks.length === 1) {
        return interaction.editReply({
          embeds: [
            buildSuccessEmbed(
              `▶️ Playing **${truncate(tracks[0].title, 64)}** — Live Player HUD is active in <#${vcCheck.voiceChannel.id}>!`
            ),
          ],
        });
      }

      const badge = SOURCE_BADGES[source] || SOURCE_BADGES.other;
      if (isPlaylist && tracks.length > 1) {
        const embed = buildInfoEmbed(
          `💿 Queued ${tracks.length} Tracks`,
          `Loaded **${playlistName || 'Playlist / Mix'}** (${badge.emoji} ${badge.label})${shuffle ? ' • 🔀 Shuffled' : ''}${playNext ? ' • ⏫ Up Next' : ''}.\n` +
            `First track: **${truncate(tracks[0].title, 60)}**`,
          BRAND.COLORS.MAGENTA
        );
        return interaction.editReply({ embeds: [embed] });
      }

      const t = tracks[0];
      const embed = buildInfoEmbed(
        `➕ Added to Queue${playNext ? ' (Play Next)' : ''}`,
        `${badge.emoji} **[${truncate(t.title, 70)}](${t.url})**\n` +
          `Artist: **${t.artist || 'Unknown'}** • Duration: \`${formatDuration(t.durationSec)}\` • Position: **#${playNext ? 1 : player.queue.length}**`,
        BRAND.COLORS.CYAN
      );
      if (t.thumbnail) embed.setThumbnail(t.thumbnail);
      return interaction.editReply({ embeds: [embed] });
    } catch (err) {
      return interaction.editReply({
        embeds: [buildErrorEmbed(err.message || 'Failed to play that song or link.')],
      });
    }
  },
};
