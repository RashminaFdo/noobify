import { EmbedBuilder, SlashCommandBuilder, MessageFlags } from 'discord.js';
import { BRAND } from '../config/constants.js';
import { db } from '../services/database.js';
import { playerManager } from '../services/playerManager.js';
import { resolveQuery } from '../services/resolver.js';
import {
  buildErrorEmbed,
  buildInfoEmbed,
  buildPlaylistActionRows,
  buildPlaylistViewEmbed,
  buildSuccessEmbed,
} from '../utils/embeds.js';
import { checkSameVoiceChannel } from '../utils/permissions.js';
import { truncate } from '../utils/time.js';

export const playlistCommand = {
  data: new SlashCommandBuilder()
    .setName('playlist')
    .setDescription('Create, import, rename, share, and play Public & Private Noobverse playlists!')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create a new empty Public or Private playlist')
        .addStringOption((o) => o.setName('name').setDescription('Custom playlist name').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('visibility')
            .setDescription('Public (shared with Noobverse) or Private (only you)')
            .setRequired(true)
            .addChoices(
              { name: '🌐 Public (Shared with everyone)', value: 'public' },
              { name: '🔒 Private (Only you can see & play)', value: 'private' }
            )
        )
        .addBooleanOption((o) =>
          o.setName('collaborative').setDescription('Allow other members to add songs to this public playlist (default: true)')
        )
        .addStringOption((o) => o.setName('description').setDescription('Short description or vibe tag'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('import')
        .setDescription('Import any YouTube Mix, YT Playlist, Spotify, Apple, Deezer, or SoundCloud link & rename it!')
        .addStringOption((o) =>
          o.setName('link').setDescription('YouTube Mix, YouTube Playlist, Spotify, Apple Music, Deezer, or SoundCloud URL').setRequired(true)
        )
        .addStringOption((o) => o.setName('name').setDescription('Rename it to anything you want!').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('visibility')
            .setDescription('Public (shared with everyone) or Private (only you)')
            .setRequired(true)
            .addChoices(
              { name: '🌐 Public (Shared with everyone)', value: 'public' },
              { name: '🔒 Private (Only you can see & play)', value: 'private' }
            )
        )
        .addBooleanOption((o) =>
          o.setName('collaborative').setDescription('Let other members add songs to this public playlist too (default: true)')
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('play')
        .setDescription('Play any Public playlist or your own Private playlist')
        .addStringOption((o) =>
          o.setName('playlist').setDescription('Playlist name').setRequired(true).setAutocomplete(true)
        )
        .addBooleanOption((o) => o.setName('shuffle').setDescription('Shuffle tracks before playing'))
        .addBooleanOption((o) => o.setName('next').setDescription('Insert at front of queue'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('list')
        .setDescription('Browse all Public playlists, your Private playlists, or a member’s public playlists')
        .addStringOption((o) =>
          o
            .setName('filter')
            .setDescription('Which playlists to show')
            .addChoices(
              { name: '✨ All Accessible (Public + My Private)', value: 'all' },
              { name: '🌐 Public Community Playlists', value: 'public' },
              { name: '👤 My Playlists (Public & Private)', value: 'mine' },
              { name: '🔒 Only My Private Playlists', value: 'private' },
              { name: '❤️ Liked Playlists', value: 'liked' }
            )
        )
        .addUserOption((o) => o.setName('member').setDescription('Filter by a specific Noobverse member'))
        .addStringOption((o) =>
          o
            .setName('sort')
            .setDescription('Sort order')
            .addChoices(
              { name: '🔥 Most Played', value: 'popular' },
              { name: '🕒 Recently Updated', value: 'recent' },
              { name: '🔤 Alphabetical', value: 'name' }
            )
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('view')
        .setDescription('Inspect tracks inside a playlist & play, shuffle, or like it')
        .addStringOption((o) =>
          o.setName('playlist').setDescription('Playlist name').setRequired(true).setAutocomplete(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Add a single song, search word, or entire link/mix into a playlist')
        .addStringOption((o) =>
          o.setName('playlist').setDescription('Target playlist').setRequired(true).setAutocomplete(true)
        )
        .addStringOption((o) =>
          o.setName('query').setDescription('Song name, YouTube/Spotify/etc. link, or playlist link').setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('addcurrent')
        .setDescription('Add the song playing RIGHT NOW to your playlist or any public collaborative playlist!')
        .addStringOption((o) =>
          o.setName('playlist').setDescription('Target playlist').setRequired(true).setAutocomplete(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('savequeue')
        .setDescription('Save the entire active server queue + current song into a new named playlist')
        .addStringOption((o) => o.setName('name').setDescription('Name for the new playlist').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('visibility')
            .setDescription('Public or Private')
            .setRequired(true)
            .addChoices(
              { name: '🌐 Public', value: 'public' },
              { name: '🔒 Private', value: 'private' }
            )
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('rename')
        .setDescription('Rename any of your playlists to whatever you want')
        .addStringOption((o) =>
          o.setName('playlist').setDescription('Your playlist').setRequired(true).setAutocomplete(true)
        )
        .addStringOption((o) => o.setName('new_name').setDescription('New custom name').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('visibility')
        .setDescription('Switch one of your playlists between Public and Private (or toggle collaboration)')
        .addStringOption((o) =>
          o.setName('playlist').setDescription('Your playlist').setRequired(true).setAutocomplete(true)
        )
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('Public or Private')
            .setRequired(true)
            .addChoices(
              { name: '🌐 Public (Shared with Noobverse)', value: 'public' },
              { name: '🔒 Private (Only You)', value: 'private' }
            )
        )
        .addBooleanOption((o) => o.setName('collaborative').setDescription('Allow others to add songs (when Public)'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove a track by its track number from one of your playlists')
        .addStringOption((o) =>
          o.setName('playlist').setDescription('Your playlist').setRequired(true).setAutocomplete(true)
        )
        .addIntegerOption((o) => o.setName('position').setDescription('Track number (from /playlist view)').setRequired(true).setMinValue(1))
    )
    .addSubcommand((sub) =>
      sub
        .setName('clone')
        .setDescription('Fork/copy any Public playlist into your own library under a new name')
        .addStringOption((o) =>
          o.setName('playlist').setDescription('Source playlist to clone').setRequired(true).setAutocomplete(true)
        )
        .addStringOption((o) => o.setName('new_name').setDescription('Your new playlist name').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('visibility')
            .setDescription('Public or Private')
            .addChoices(
              { name: '🔒 Private (Only You)', value: 'private' },
              { name: '🌐 Public (Shared)', value: 'public' }
            )
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('delete')
        .setDescription('Permanently delete one of your playlists')
        .addStringOption((o) =>
          o.setName('playlist').setDescription('Your playlist').setRequired(true).setAutocomplete(true)
        )
    ),

  async autocomplete(interaction) {
    const sub = interaction.options.getSubcommand(false);
    const focused = interaction.options.getFocused();

    let mode = 'view';
    if (['rename', 'visibility', 'remove', 'delete'].includes(sub)) mode = 'manage';
    if (['add', 'addcurrent'].includes(sub)) mode = 'add';

    const list = db.searchAccessiblePlaylists(interaction.guildId, interaction.user.id, focused, mode, 25);
    await interaction
      .respond(
        list.map((p) => {
          const icon = p.visibility === 'private' ? '🔒' : p.collaborative ? '🌐🤝' : '🌐';
          return {
            name: truncate(`${icon} ${p.name} • ${p.track_count} songs (by ${p.owner_tag})`, 100),
            value: p.id,
          };
        })
      )
      .catch(() => {});
  },

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const userId = interaction.user.id;
    const userTag = interaction.member?.displayName || interaction.user.username;
    const guildId = interaction.guildId;

    // -----------------------------------------------------------------------
    // CREATE
    // -----------------------------------------------------------------------
    if (sub === 'create') {
      const name = interaction.options.getString('name', true);
      const visibility = interaction.options.getString('visibility', true);
      const collaborative = interaction.options.getBoolean('collaborative');
      const description = interaction.options.getString('description') || '';

      try {
        const pl = db.createPlaylist({
          guildId,
          ownerId: userId,
          ownerTag: userTag,
          name,
          visibility,
          collaborative,
          description,
        });
        const isPriv = pl.visibility === 'private';
        return interaction.reply({
          embeds: [
            buildSuccessEmbed(
              `💿 Created ${isPriv ? '🔒 **Private**' : '🌐 **Public**'} playlist **${pl.name}**!\n` +
                `Add songs anytime with \`/playlist add\` or click **➕ Save to Playlist** while listening.`
            ),
          ],
          flags: (isPriv) ? MessageFlags.Ephemeral : undefined,
        });
      } catch (err) {
        return interaction.reply({ embeds: [buildErrorEmbed(err.message)], flags: MessageFlags.Ephemeral });
      }
    }

    // -----------------------------------------------------------------------
    // IMPORT (YouTube Mix, YT Playlist, Spotify, Apple Music, Deezer, SoundCloud)
    // -----------------------------------------------------------------------
    if (sub === 'import') {
      const link = interaction.options.getString('link', true).trim();
      const name = interaction.options.getString('name', true).trim();
      const visibility = interaction.options.getString('visibility', true);
      const collaborative = interaction.options.getBoolean('collaborative');
      const isPriv = visibility === 'private';

      await interaction.deferReply({ flags: (isPriv) ? MessageFlags.Ephemeral : undefined });

      try {
        const resolved = await resolveQuery(link, { id: userId, tag: userTag }, { maxPlaylistItems: 100 });
        if (!resolved.tracks || resolved.tracks.length === 0) {
          return interaction.editReply({ embeds: [buildErrorEmbed('No tracks could be extracted from that link.')] });
        }

        const pl = db.createPlaylist({
          guildId,
          ownerId: userId,
          ownerTag: userTag,
          name,
          description: `Imported from ${resolved.source.toUpperCase()}${resolved.playlistName ? ` (${resolved.playlistName})` : ''}`,
          visibility,
          collaborative,
          sourceUrl: link,
          coverUrl: resolved.coverUrl || resolved.tracks[0]?.thumbnail || null,
        });

        db.addTracksToPlaylist(pl.id, resolved.tracks, userId, userTag);
        const updated = db.getPlaylistById(pl.id);
        const tracks = db.getPlaylistTracks(pl.id);
        const { embed, safePage, totalPages } = buildPlaylistViewEmbed(updated, tracks, 1);

        return interaction.editReply({
          content: `✅ Imported **${tracks.length}** tracks and saved as **${updated.name}** (${isPriv ? '🔒 Private' : '🌐 Public — everyone in Noobverse can find & play it!'})`,
          embeds: [embed],
          components: buildPlaylistActionRows(updated, safePage, totalPages),
        });
      } catch (err) {
        return interaction.editReply({ embeds: [buildErrorEmbed(err.message)] });
      }
    }

    // -----------------------------------------------------------------------
    // LIST
    // -----------------------------------------------------------------------
    if (sub === 'list') {
      const filter = interaction.options.getString('filter') || 'all';
      const member = interaction.options.getUser('member');
      const sort = interaction.options.getString('sort') || 'popular';
      const isPrivateOnly = filter === 'private';

      const playlists = db.listPlaylists({
        guildId,
        userId,
        filter,
        memberId: member?.id || null,
        sort,
        limit: 25,
      });

      if (playlists.length === 0) {
        return interaction.reply({
          embeds: [
            buildInfoEmbed(
              '💿 No Playlists Found',
              'No playlists match that filter yet! Create one with `/playlist create` or import a YouTube Mix / Spotify playlist with `/playlist import`.'
            ),
          ],
          flags: (isPrivateOnly) ? MessageFlags.Ephemeral : undefined,
        });
      }

      const lines = playlists.map((p, i) => {
        const visIcon = p.visibility === 'private' ? '🔒' : p.collaborative ? '🌐🤝' : '🌐';
        return `**${i + 1}.** ${visIcon} **${p.name}** — \`${p.track_count} songs\` • by **${p.owner_tag}** • ▶️ ${p.play_count} • ❤️ ${p.likes_count}`;
      });

      const title = member
        ? `💿 ${member.username}’s Public Playlists`
        : filter === 'public'
          ? '🌐 Noobverse Public Playlists'
          : filter === 'private'
            ? '🔒 Your Private Playlists'
            : filter === 'mine'
              ? '👤 Your Playlists'
              : filter === 'liked'
                ? '❤️ Your Liked Playlists'
                : '💿 Noobify Playlists (Public + Yours)';

      const embed = new EmbedBuilder()
        .setColor(BRAND.COLORS.CYAN)
        .setTitle(title)
        .setDescription(lines.join('\n'))
        .setFooter({ text: 'Tip: Run /playlist play <name> or /playlist view <name> • 🔒 = Private, 🌐🤝 = Public Collaborative' });

      return interaction.reply({ embeds: [embed], flags: (isPrivateOnly || filter === 'mine') ? MessageFlags.Ephemeral : undefined });
    }

    // -----------------------------------------------------------------------
    // VIEW
    // -----------------------------------------------------------------------
    if (sub === 'view') {
      const idOrName = interaction.options.getString('playlist', true);
      const pl = db.resolveAccessiblePlaylist(guildId, userId, idOrName);
      if (!pl) {
        return interaction.reply({
          embeds: [buildErrorEmbed('Playlist not found (or it is a Private playlist owned by someone else).')],
          flags: MessageFlags.Ephemeral,
        });
      }

      const tracks = db.getPlaylistTracks(pl.id);
      const { embed, safePage, totalPages } = buildPlaylistViewEmbed(pl, tracks, 1);
      return interaction.reply({
        embeds: [embed],
        components: buildPlaylistActionRows(pl, safePage, totalPages),
        flags: (pl.visibility === 'private') ? MessageFlags.Ephemeral : undefined,
      });
    }

    // -----------------------------------------------------------------------
    // PLAY
    // -----------------------------------------------------------------------
    if (sub === 'play') {
      const idOrName = interaction.options.getString('playlist', true);
      const shuffle = interaction.options.getBoolean('shuffle') || false;
      const playNext = interaction.options.getBoolean('next') || false;

      const pl = db.resolveAccessiblePlaylist(guildId, userId, idOrName);
      if (!pl) {
        return interaction.reply({
          embeds: [buildErrorEmbed('Playlist not found (or it is a Private playlist owned by another member).')],
          flags: MessageFlags.Ephemeral,
        });
      }

      const existingPlayer = playerManager.get(guildId);
      const vcCheck = checkSameVoiceChannel(interaction, existingPlayer);
      if (!vcCheck.ok) {
        return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
      }

      const rows = db.getPlaylistTracks(pl.id);
      if (rows.length === 0) {
        return interaction.reply({
          embeds: [buildErrorEmbed(`Playlist **${pl.name}** has no tracks yet!`)],
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.deferReply({ flags: (pl.visibility === 'private') ? MessageFlags.Ephemeral : undefined });

      try {
        db.incrementPlaylistPlayCount(pl.id);
        const tracks = rows.map((r) => ({
          title: r.title,
          artist: r.artist,
          durationSec: r.duration_sec,
          url: r.url,
          streamQuery: r.stream_query,
          thumbnail: r.thumbnail,
          source: r.source,
          requestedBy: { id: userId, tag: userTag },
        }));

        const player = playerManager.getOrCreate(guildId);
        await player.connect(vcCheck.voiceChannel, interaction.channelId);
        await player.enqueue(tracks, { playNext, shuffle });

        return interaction.editReply({
          embeds: [
            buildSuccessEmbed(
              `▶️ Queued **${tracks.length}** tracks from ${pl.visibility === 'private' ? '🔒' : '🌐'} **${pl.name}** (by ${pl.owner_tag})${shuffle ? ' • 🔀 Shuffled' : ''}!`
            ),
          ],
        });
      } catch (err) {
        return interaction.editReply({ embeds: [buildErrorEmbed(err.message)] });
      }
    }

    // -----------------------------------------------------------------------
    // ADD (single song or link/mix to existing playlist)
    // -----------------------------------------------------------------------
    if (sub === 'add') {
      const idOrName = interaction.options.getString('playlist', true);
      const query = interaction.options.getString('query', true);

      const pl = db.resolveAccessiblePlaylist(guildId, userId, idOrName);
      if (!pl) {
        return interaction.reply({ embeds: [buildErrorEmbed('Playlist not found or is private.')], flags: MessageFlags.Ephemeral });
      }
      if (!db.canAddTracksToPlaylist(pl, userId)) {
        return interaction.reply({
          embeds: [buildErrorEmbed(`**${pl.name}** is read-only. Only **${pl.owner_tag}** can add tracks to it.`)],
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.deferReply({ flags: (pl.visibility === 'private') ? MessageFlags.Ephemeral : undefined });
      try {
        const resolved = await resolveQuery(query, { id: userId, tag: userTag }, { maxPlaylistItems: 60 });
        db.addTracksToPlaylist(pl.id, resolved.tracks, userId, userTag);
        return interaction.editReply({
          embeds: [
            buildSuccessEmbed(
              resolved.tracks.length === 1
                ? `➕ Added **${resolved.tracks[0].title}** to **${pl.name}**!`
                : `➕ Added **${resolved.tracks.length}** tracks to **${pl.name}**!`
            ),
          ],
        });
      } catch (err) {
        return interaction.editReply({ embeds: [buildErrorEmbed(err.message)] });
      }
    }

    // -----------------------------------------------------------------------
    // ADDCURRENT (Add the currently playing song to your or any collab playlist!)
    // -----------------------------------------------------------------------
    if (sub === 'addcurrent') {
      const player = playerManager.get(guildId);
      if (!player?.current) {
        return interaction.reply({ embeds: [buildErrorEmbed('Nothing is playing right now!')], flags: MessageFlags.Ephemeral });
      }

      const idOrName = interaction.options.getString('playlist', true);
      const pl = db.resolveAccessiblePlaylist(guildId, userId, idOrName);
      if (!pl) {
        return interaction.reply({ embeds: [buildErrorEmbed('Playlist not found or is private.')], flags: MessageFlags.Ephemeral });
      }
      if (!db.canAddTracksToPlaylist(pl, userId)) {
        return interaction.reply({
          embeds: [buildErrorEmbed(`You don't have permission to add songs to **${pl.name}**.`)],
          flags: MessageFlags.Ephemeral,
        });
      }

      db.addTracksToPlaylist(pl.id, [player.current], userId, userTag);
      return interaction.reply({
        embeds: [buildSuccessEmbed(`➕ Added **${player.current.title}** to **${pl.name}**!`)],
        flags: (pl.visibility === 'private') ? MessageFlags.Ephemeral : undefined,
      });
    }

    // -----------------------------------------------------------------------
    // SAVEQUEUE
    // -----------------------------------------------------------------------
    if (sub === 'savequeue') {
      const player = playerManager.get(guildId);
      if (!player || (!player.current && player.queue.length === 0)) {
        return interaction.reply({ embeds: [buildErrorEmbed('There is no active queue to save!')], flags: MessageFlags.Ephemeral });
      }

      const name = interaction.options.getString('name', true);
      const visibility = interaction.options.getString('visibility', true);
      const allTracks = [...(player.current ? [player.current] : []), ...player.queue];

      try {
        const pl = db.createPlaylist({
          guildId,
          ownerId: userId,
          ownerTag: userTag,
          name,
          description: `Saved live queue (${allTracks.length} tracks)`,
          visibility,
          coverUrl: allTracks[0]?.thumbnail || null,
        });
        db.addTracksToPlaylist(pl.id, allTracks, userId, userTag);
        return interaction.reply({
          embeds: [
            buildSuccessEmbed(
              `💾 Saved **${allTracks.length}** songs from the current queue into ${visibility === 'private' ? '🔒' : '🌐'} **${pl.name}**!`
            ),
          ],
          flags: (visibility === 'private') ? MessageFlags.Ephemeral : undefined,
        });
      } catch (err) {
        return interaction.reply({ embeds: [buildErrorEmbed(err.message)], flags: MessageFlags.Ephemeral });
      }
    }

    // -----------------------------------------------------------------------
    // RENAME
    // -----------------------------------------------------------------------
    if (sub === 'rename') {
      const idOrName = interaction.options.getString('playlist', true);
      const newName = interaction.options.getString('new_name', true);
      const pl = db.resolveAccessiblePlaylist(guildId, userId, idOrName);
      if (!pl) return interaction.reply({ embeds: [buildErrorEmbed('Playlist not found.')], flags: MessageFlags.Ephemeral });

      try {
        const oldName = pl.name;
        const updated = db.renamePlaylist(pl.id, userId, newName);
        return interaction.reply({
          embeds: [buildSuccessEmbed(`✏️ Renamed playlist **${oldName}** → **${updated.name}**!`)],
          flags: (updated.visibility === 'private') ? MessageFlags.Ephemeral : undefined,
        });
      } catch (err) {
        return interaction.reply({ embeds: [buildErrorEmbed(err.message)], flags: MessageFlags.Ephemeral });
      }
    }

    // -----------------------------------------------------------------------
    // VISIBILITY
    // -----------------------------------------------------------------------
    if (sub === 'visibility') {
      const idOrName = interaction.options.getString('playlist', true);
      const mode = interaction.options.getString('mode', true);
      const collab = interaction.options.getBoolean('collaborative');
      const pl = db.resolveAccessiblePlaylist(guildId, userId, idOrName);
      if (!pl) return interaction.reply({ embeds: [buildErrorEmbed('Playlist not found.')], flags: MessageFlags.Ephemeral });

      try {
        const updated = db.updatePlaylistVisibility(pl.id, userId, mode, collab);
        return interaction.reply({
          embeds: [
            buildSuccessEmbed(
              `🔐 Updated **${updated.name}** → ${updated.visibility === 'private' ? '🔒 **Private (Only You)**' : `🌐 **Public** (${updated.collaborative ? 'Collaborative' : 'Read-Only'})`}`
            ),
          ],
          flags: (updated.visibility === 'private') ? MessageFlags.Ephemeral : undefined,
        });
      } catch (err) {
        return interaction.reply({ embeds: [buildErrorEmbed(err.message)], flags: MessageFlags.Ephemeral });
      }
    }

    // -----------------------------------------------------------------------
    // REMOVE TRACK
    // -----------------------------------------------------------------------
    if (sub === 'remove') {
      const idOrName = interaction.options.getString('playlist', true);
      const pos = interaction.options.getInteger('position', true);
      const pl = db.resolveAccessiblePlaylist(guildId, userId, idOrName);
      if (!pl) return interaction.reply({ embeds: [buildErrorEmbed('Playlist not found.')], flags: MessageFlags.Ephemeral });

      try {
        const removed = db.removeTrackFromPlaylist(pl.id, userId, pos);
        return interaction.reply({
          embeds: [buildSuccessEmbed(`🗑️ Removed **#${pos} ${removed.title}** from **${pl.name}**.`)],
          flags: (pl.visibility === 'private') ? MessageFlags.Ephemeral : undefined,
        });
      } catch (err) {
        return interaction.reply({ embeds: [buildErrorEmbed(err.message)], flags: MessageFlags.Ephemeral });
      }
    }

    // -----------------------------------------------------------------------
    // CLONE
    // -----------------------------------------------------------------------
    if (sub === 'clone') {
      const idOrName = interaction.options.getString('playlist', true);
      const newName = interaction.options.getString('new_name', true);
      const visibility = interaction.options.getString('visibility') || 'private';
      const pl = db.resolveAccessiblePlaylist(guildId, userId, idOrName);
      if (!pl) return interaction.reply({ embeds: [buildErrorEmbed('Playlist not found or is private.')], flags: MessageFlags.Ephemeral });

      try {
        const cloned = db.clonePlaylist(pl.id, guildId, userId, userTag, newName, visibility);
        return interaction.reply({
          embeds: [
            buildSuccessEmbed(
              `📋 Cloned **${pl.name}** (${cloned.track_count} songs) into your ${visibility === 'private' ? '🔒 Private' : '🌐 Public'} playlist **${cloned.name}**!`
            ),
          ],
          flags: (visibility === 'private') ? MessageFlags.Ephemeral : undefined,
        });
      } catch (err) {
        return interaction.reply({ embeds: [buildErrorEmbed(err.message)], flags: MessageFlags.Ephemeral });
      }
    }

    // -----------------------------------------------------------------------
    // DELETE
    // -----------------------------------------------------------------------
    if (sub === 'delete') {
      const idOrName = interaction.options.getString('playlist', true);
      const pl = db.resolveAccessiblePlaylist(guildId, userId, idOrName);
      if (!pl) return interaction.reply({ embeds: [buildErrorEmbed('Playlist not found.')], flags: MessageFlags.Ephemeral });

      try {
        db.deletePlaylist(pl.id, userId);
        return interaction.reply({
          embeds: [buildSuccessEmbed(`🗑️ Permanently deleted playlist **${pl.name}**.`)],
          flags: MessageFlags.Ephemeral,
        });
      } catch (err) {
        return interaction.reply({ embeds: [buildErrorEmbed(err.message)], flags: MessageFlags.Ephemeral });
      }
    }
  },
};
