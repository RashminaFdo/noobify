import { EmbedBuilder, SlashCommandBuilder, MessageFlags } from 'discord.js';
import { BRAND } from '../config/constants.js';
import { db } from '../services/database.js';
import { playerManager } from '../services/playerManager.js';
import { fetchLyrics } from '../services/lyricsService.js';
import { liveLyricsController } from '../services/liveLyricsController.js';
import { buildErrorEmbed, buildInfoEmbed, buildSuccessEmbed } from '../utils/embeds.js';
import { checkSameVoiceChannel } from '../utils/permissions.js';
import { formatDuration, formatTimestampMs, truncate } from '../utils/time.js';

export const likeCommand = {
  data: new SlashCommandBuilder()
    .setName('like')
    .setDescription('Instantly save the currently playing song to your personal ❤️ Liked Songs playlist!'),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    if (!player?.current) {
      return interaction.reply({ embeds: [buildErrorEmbed('Nothing is currently playing!')], flags: MessageFlags.Ephemeral });
    }

    const userTag = interaction.member?.displayName || interaction.user.username;
    const liked = db.ensureLikedPlaylist(interaction.guildId, interaction.user.id, userTag);
    db.addTracksToPlaylist(liked.id, [player.current], interaction.user.id, userTag);

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          `❤️ Saved **${player.current.title}** to your private **Liked Songs** playlist!\nPlay it anytime with \`/playlist play Liked Songs\`.`
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
  },
};

export const grabCommand = {
  data: new SlashCommandBuilder()
    .setName('grab')
    .setDescription('Send the currently playing song, link, and timestamp directly to your DMs!'),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    if (!player?.current) {
      return interaction.reply({ embeds: [buildErrorEmbed('Nothing is playing right now.')], flags: MessageFlags.Ephemeral });
    }

    const track = player.current;
    const embed = new EmbedBuilder()
      .setColor(BRAND.COLORS.MAGENTA)
      .setTitle(`📩 Grabbed from ${interaction.guild.name}`)
      .setDescription(
        `**[${track.title}](${track.url})**\n` +
          `Artist: **${track.artist || 'Unknown'}**\n` +
          `Timestamp: \`${formatTimestampMs(player.getCurrentPlaybackMs())}\` / \`${formatDuration(track.durationSec)}\`\n` +
          `Direct Link: ${track.url}`
      )
      .setFooter({ text: 'Noobify • Noobverse Music' })
      .setTimestamp();

    if (track.thumbnail) embed.setThumbnail(track.thumbnail);

    try {
      await interaction.user.send({ embeds: [embed] });
      await interaction.reply({
        embeds: [buildSuccessEmbed(`📩 Sent **${truncate(track.title, 50)}** directly to your DMs!`)],
        flags: MessageFlags.Ephemeral,
      });
    } catch {
      await interaction.reply({
        embeds: [buildErrorEmbed('Could not DM you! Please enable Direct Messages from server members in Discord privacy settings.')],
        flags: MessageFlags.Ephemeral,
      });
    }
  },
};

export const lyricsCommand = {
  data: new SlashCommandBuilder()
    .setName('lyrics')
    .setDescription('Show Real-Time Live Synced Karaoke Lyrics or full lyrics for any song (100% Free)!')
    .addStringOption((opt) =>
      opt
        .setName('mode')
        .setDescription('Live Synced Karaoke or Full Text')
        .addChoices(
          { name: '🎤 Live Synced Karaoke (Auto-scrolling!)', value: 'live' },
          { name: '📜 Full Lyrics Text', value: 'full' }
        )
    )
    .addStringOption((opt) =>
      opt.setName('query').setDescription('Optional song name (defaults to the currently playing track)')
    ),

  async execute(interaction) {
    const mode = interaction.options.getString('mode') || 'live';
    const customQuery = interaction.options.getString('query')?.trim();
    const player = playerManager.get(interaction.guildId);

    await interaction.deferReply();

    // Live Synced Karaoke Mode for active track
    if (mode === 'live' && !customQuery) {
      if (!player?.current) {
        return interaction.editReply({
          embeds: [buildErrorEmbed('Nothing is playing right now! Pass a `query:` to search lyrics for any song.')],
        });
      }
      try {
        await liveLyricsController.start(player, interaction);
        return;
      } catch (err) {
        return interaction.editReply({ embeds: [buildErrorEmbed(err.message)] });
      }
    }

    // Full Lyrics Mode (current song or custom query)
    const title = customQuery || player?.current?.title;
    const artist = customQuery ? '' : player?.current?.artist || '';
    const dur = customQuery ? 0 : player?.current?.durationSec || 0;

    if (!title) {
      return interaction.editReply({ embeds: [buildErrorEmbed('Nothing is playing and no song query was provided.')] });
    }

    const res = await fetchLyrics(title, artist, dur);
    if (!res.found) {
      return interaction.editReply({
        embeds: [buildErrorEmbed(`No lyrics found for **${title}**.`)],
      });
    }

    const text = res.plainLyrics || res.syncedLines.map((l) => l.text).join('\n');
    const chunks = [];
    for (let i = 0; i < text.length; i += 3800) {
      chunks.push(text.slice(i, i + 3800));
    }

    const embed = new EmbedBuilder()
      .setColor(BRAND.COLORS.CYAN)
      .setTitle(`📜 Lyrics: ${res.trackName}${res.artistName ? ` — ${res.artistName}` : ''}`)
      .setDescription(chunks[0])
      .setFooter({
        text: `Source: ${res.source}${res.synced ? ' • Synced LRC Available (try /lyrics mode:live!)' : ''}`,
      });

    await interaction.editReply({ embeds: [embed] });
  },
};

export const sleepTimerCommand = {
  data: new SlashCommandBuilder()
    .setName('sleeptimer')
    .setDescription('Set an automatic sleep timer to stop playback after N minutes (0 to cancel).')
    .addIntegerOption((opt) =>
      opt.setName('minutes').setDescription('Minutes until auto-stop (0 to cancel)').setRequired(true).setMinValue(0).setMaxValue(480)
    ),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
    if (!player) return interaction.reply({ embeds: [buildErrorEmbed('Noobify is not active.')], flags: MessageFlags.Ephemeral });

    const mins = interaction.options.getInteger('minutes', true);
    const endsAt = player.setSleepTimer(mins);
    if (!endsAt) {
      return interaction.reply({ embeds: [buildSuccessEmbed('⏰ Sleep timer cancelled.')] });
    }
    const unix = Math.floor(endsAt / 1000);
    await interaction.reply({
      embeds: [buildSuccessEmbed(`😴 Sleep timer set! Music will stop <t:${unix}:R> (at <t:${unix}:t>).`)],
    });
  },
};

export const sessionCommand = {
  data: new SlashCommandBuilder()
    .setName('session')
    .setDescription('Bookmark your entire active queue & exact timestamp to resume later!')
    .addSubcommand((sub) =>
      sub
        .setName('save')
        .setDescription('Save current track, exact timestamp, filter, and full queue')
        .addStringOption((o) => o.setName('name').setDescription('Bookmark name (e.g. Late Night Grind)').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('resume')
        .setDescription('Resume a previously bookmarked listening session right where you left off')
        .addStringOption((o) => o.setName('name').setDescription('Bookmark name').setRequired(true))
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('List all your saved queue bookmarks'))
    .addSubcommand((sub) =>
      sub
        .setName('delete')
        .setDescription('Delete a saved queue bookmark')
        .addStringOption((o) => o.setName('name').setDescription('Bookmark name').setRequired(true))
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guildId;
    const userId = interaction.user.id;
    const userTag = interaction.member?.displayName || interaction.user.username;

    if (sub === 'list') {
      const list = db.listSessions(guildId, userId);
      if (list.length === 0) {
        return interaction.reply({
          embeds: [buildInfoEmbed('🔖 Saved Sessions', 'You have no saved queue bookmarks yet. Use `/session save <name>`!')],
          flags: MessageFlags.Ephemeral,
        });
      }
      const lines = list.map((s, i) => {
        const count = JSON.parse(s.tracks_json || '[]').length;
        return `**${i + 1}. ${s.name}** — \`${count} tracks\` • resumed at \`${formatDuration(s.seek_sec)}\` • FX: \`${s.filter_name}\``;
      });
      return interaction.reply({
        embeds: [buildInfoEmbed('🔖 Your Saved Sessions', lines.join('\n'))],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (sub === 'delete') {
      const name = interaction.options.getString('name', true);
      const removed = db.deleteSession(guildId, userId, name);
      if (!removed) {
        return interaction.reply({ embeds: [buildErrorEmbed(`Session "${name}" not found.`)], flags: MessageFlags.Ephemeral });
      }
      return interaction.reply({ embeds: [buildSuccessEmbed(`🗑️ Deleted session bookmark **${removed.name}**.`)], flags: MessageFlags.Ephemeral });
    }

    if (sub === 'save') {
      const player = playerManager.get(guildId);
      if (!player || (!player.current && player.queue.length === 0)) {
        return interaction.reply({ embeds: [buildErrorEmbed('Nothing is playing to bookmark!')], flags: MessageFlags.Ephemeral });
      }
      const name = interaction.options.getString('name', true);
      const tracks = [...(player.current ? [player.current] : []), ...player.queue];
      const seekSec = Math.floor(player.getCurrentPlaybackMs() / 1000);

      db.saveSession({
        guildId,
        userId,
        userTag,
        name,
        tracks,
        currentIndex: 0,
        seekSec,
        filterName: player.filterKey,
        loopMode: player.loopMode,
      });
      return interaction.reply({
        embeds: [
          buildSuccessEmbed(
            `🔖 Saved session **${name}** (${tracks.length} tracks, paused at \`${formatDuration(seekSec)}\`, FX: \`${player.filterKey}\`).\nResume anytime with \`/session resume ${name}\`!`
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (sub === 'resume') {
      const name = interaction.options.getString('name', true);
      const session = db.getSessionByName(guildId, userId, name);
      if (!session) {
        return interaction.reply({ embeds: [buildErrorEmbed(`Session "${name}" not found.`)], flags: MessageFlags.Ephemeral });
      }

      const existing = playerManager.get(guildId);
      const vcCheck = checkSameVoiceChannel(interaction, existing);
      if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });

      const tracks = JSON.parse(session.tracks_json || '[]');
      if (tracks.length === 0) {
        return interaction.reply({ embeds: [buildErrorEmbed('That saved session has no tracks.')], flags: MessageFlags.Ephemeral });
      }

      await interaction.deferReply();
      try {
        const player = playerManager.getOrCreate(guildId);
        await player.connect(vcCheck.voiceChannel, interaction.channelId);
        player.stopPlaybackOnly();
        player.filterKey = session.filter_name || 'off';
        player.loopMode = session.loop_mode || 'off';
        const [first, ...rest] = tracks;
        player.queue.push(...rest);
        await player.playTrack(first, Number(session.seek_sec || 0), { announce: false });

        return interaction.editReply({
          embeds: [
            buildSuccessEmbed(
              `▶️ Resumed session **${session.name}** — **${first.title}** at \`${formatDuration(session.seek_sec)}\` (+${rest.length} queued)!`
            ),
          ],
        });
      } catch (err) {
        return interaction.editReply({ embeds: [buildErrorEmbed(err.message)] });
      }
    }
  },
};
