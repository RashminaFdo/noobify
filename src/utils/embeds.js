import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import { AUDIO_FILTERS, BRAND, SOURCE_BADGES } from '../config/constants.js';
import { buildProgressBar, formatDuration, truncate } from './time.js';
import { generateNowPlayingCard } from './nowPlayingCard.js';

export function buildInfoEmbed(title, description, color = BRAND.COLORS.CYAN) {
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription(description)
    .setFooter({ text: 'Noobify • Noobverse Music (100% Free Forever)' });
}

export function buildErrorEmbed(message) {
  return new EmbedBuilder()
    .setColor(BRAND.COLORS.ERROR)
    .setDescription(`⚠️ ${message}`);
}

export function buildSuccessEmbed(message) {
  return new EmbedBuilder()
    .setColor(BRAND.COLORS.SUCCESS)
    .setDescription(`✅ ${message}`);
}

/**
 * 2-Row Interactive Player Controller attached to Now Playing & #noobify-requests HUD.
 */
export function buildPlayerControlRows(player) {
  const paused = player.isPaused();
  const loopLabel =
    player.loopMode === 'track'
      ? 'Loop: 1'
      : player.loopMode === 'queue'
        ? 'Loop: All'
        : 'Loop';

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('player:prev')
      .setEmoji('⏮️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(player.history.length === 0),
    new ButtonBuilder()
      .setCustomId('player:toggle')
      .setEmoji(paused ? '▶️' : '⏸️')
      .setLabel(paused ? 'Resume' : 'Pause')
      .setStyle(paused ? ButtonStyle.Success : ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('player:skip')
      .setEmoji('⏭️')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('player:stop')
      .setEmoji('⏹️')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('player:loop')
      .setEmoji('🔁')
      .setLabel(loopLabel)
      .setStyle(player.loopMode === 'off' ? ButtonStyle.Secondary : ButtonStyle.Success)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('player:shuffle')
      .setEmoji('🔀')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(player.queue.length < 2),
    new ButtonBuilder()
      .setCustomId('player:lyrics')
      .setEmoji('🎤')
      .setLabel('Lyrics')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('player:filters')
      .setEmoji('🎛️')
      .setLabel(player.filterKey === 'off' ? 'Filters' : `FX: ${player.filterKey}`)
      .setStyle(player.filterKey === 'off' ? ButtonStyle.Secondary : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('player:save')
      .setEmoji('➕')
      .setLabel('Save')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('player:247')
      .setEmoji('🌙')
      .setLabel(player.mode247 ? '24/7 ON' : '24/7')
      .setStyle(player.mode247 ? ButtonStyle.Success : ButtonStyle.Secondary)
  );

  return [row1, row2];
}

/**
 * Builds the Live Embed + compact 2-row Buttons.
 * useAttachedCard=false gives an instant <100ms Phase-1 thumbnail embed before the PNG card upgrades in-place!
 */
export function buildNowPlayingEmbedAndComponents(player, { useAttachedCard = true } = {}) {
  const track = player.current;
  if (!track) {
    return buildStandbyHudPayload(player);
  }

  const currentMs = player.getCurrentPlaybackMs();
  const sourceBadge = SOURCE_BADGES[track.source] || SOURCE_BADGES.other;
  const filterInfo = AUDIO_FILTERS[player.filterKey] || AUDIO_FILTERS.off;
  const pausedBadge = player.isPaused() ? '  •  ⏸️ **PAUSED**' : '';
  const upNextText = player.queue[0]
    ? `\`${truncate(player.queue[0].title, 44)}\` (+${player.queue.length} queued)`
    : player.autoplay
      ? '♾️ Autoplay Mix Ready'
      : 'Queue Empty';

  const embed = new EmbedBuilder()
    .setColor(player.isPaused() ? BRAND.COLORS.WARNING : BRAND.COLORS.CYAN)
    .setAuthor({
      name: `NOOBIFY LIVE PLAYER  •  ${sourceBadge.emoji} ${sourceBadge.label}`,
    })
    .setTitle(truncate(track.title, 80))
    .setURL(track.url || null)
    .setDescription(
      `${buildProgressBar(currentMs, track.durationSec, 18)}${pausedBadge}\n` +
        `🎛️ Filter: **${filterInfo.emoji} ${filterInfo.label}**  •  🔊 Vol: **${player.volume}%**  •  🌙 24/7: **${player.mode247 ? 'ON' : 'OFF'}**\n` +
        `📜 Up Next: ${upNextText}`
    )
    .setFooter({
      text: `Requested by ${track.requestedBy?.tag || 'Noobverse Member'} • Live HUD updates automatically • Noobverse`,
    });

  if (useAttachedCard) {
    embed.setImage('attachment://noobify-nowplaying.png');
  } else if (track.thumbnail) {
    embed.setThumbnail(track.thumbnail);
  }

  return {
    embeds: [embed],
    components: buildPlayerControlRows(player),
  };
}

export function buildStandbyHudPayload(player) {
  const lastTrack = player.history?.[0];
  const embed = new EmbedBuilder()
    .setColor(BRAND.COLORS.DARK)
    .setTitle(player.mode247 ? '🌙 Noobify 24/7 Standby' : '🎧 Noobify Ready — Queue Finished')
    .setDescription(
      (lastTrack ? `Last played: **${truncate(lastTrack.title, 56)}**\n\n` : '') +
        (player.mode247
          ? 'Staying connected in voice because **24/7 Mode is ON**.\nRun `/play <song or link>`, `/playlist play`, or `/radio` anytime!'
          : 'Run `/play <song or link>`, `/playlist play`, or `/radio` to keep the music going!')
    )
    .setFooter({ text: 'Noobify • Noobverse Music (100% Free Forever)' });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('player:prev')
      .setEmoji('🔄')
      .setLabel('Replay Last')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!lastTrack),
    new ButtonBuilder()
      .setCustomId('player:247')
      .setEmoji('🌙')
      .setLabel(player.mode247 ? '24/7 ON' : '24/7')
      .setStyle(player.mode247 ? ButtonStyle.Success : ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    components: [row],
    attachments: [],
    files: [],
  };
}

/**
 * Generates the complete Now Playing Discord payload including freshly rendered high-DPI PNG HUD card.
 */
export async function buildNowPlayingPayload(player) {
  const track = player.current;
  if (!track) {
    return buildStandbyHudPayload(player);
  }

  const currentMs = player.getCurrentPlaybackMs();
  const pngBuffer = await generateNowPlayingCard({
    track,
    currentMs,
    volume: player.volume,
    filterKey: player.filterKey,
    loopMode: player.loopMode,
    mode247: player.mode247,
    autoplay: player.autoplay,
    paused: player.isPaused(),
    queueLength: player.queue.length,
  });

  const attachment = new AttachmentBuilder(pngBuffer, { name: 'noobify-nowplaying.png' });
  const { embeds, components } = buildNowPlayingEmbedAndComponents(player);

  return {
    embeds,
    files: [attachment],
    attachments: [],
    components,
  };
}

export function buildPlaylistViewEmbed(playlist, tracks, page = 1) {
  const perPage = 10;
  const totalPages = Math.max(1, Math.ceil(tracks.length / perPage));
  const safePage = Math.max(1, Math.min(totalPages, page));
  const slice = tracks.slice((safePage - 1) * perPage, safePage * perPage);

  const visBadge =
    playlist.visibility === 'private'
      ? '🔒 Private (Only You)'
      : playlist.collaborative
        ? '🌐 Public • 🤝 Collaborative (Anyone can add)'
        : '🌐 Public • 👁️ Read-Only';

  const totalSec = tracks.reduce((acc, t) => acc + Number(t.duration_sec || 0), 0);
  const lines =
    slice.length > 0
      ? slice
          .map((t, idx) => {
            const num = (safePage - 1) * perPage + idx + 1;
            const dur = t.duration_sec ? `\`[${formatDuration(t.duration_sec)}]\`` : '';
            const src = SOURCE_BADGES[t.source]?.emoji || '🎵';
            return `**${num}.** ${src} [${truncate(t.title, 52)}](${t.url || 'https://youtube.com'}) ${dur}`;
          })
          .join('\n')
      : '*This playlist has no songs yet. Use `/playlist add` or click `➕ Save to Playlist` while a song plays!*';

  const embed = new EmbedBuilder()
    .setColor(playlist.visibility === 'private' ? BRAND.COLORS.MAGENTA : BRAND.COLORS.CYAN)
    .setTitle(`💿 ${playlist.name}`)
    .setDescription(
      `${visBadge}\n` +
        (playlist.description ? `*${playlist.description}*\n\n` : '\n') +
        lines
    )
    .addFields(
      { name: '👤 Owner', value: playlist.owner_tag, inline: true },
      { name: '🎵 Tracks', value: `${tracks.length} (${formatDuration(totalSec)})`, inline: true },
      { name: '📊 Stats', value: `▶️ ${playlist.play_count} plays • ❤️ ${playlist.likes_count}`, inline: true }
    )
    .setFooter({ text: `Page ${safePage}/${totalPages} • ID: ${playlist.id} • Noobify Playlists` });

  if (playlist.cover_url) embed.setThumbnail(playlist.cover_url);
  return { embed, safePage, totalPages };
}

export function buildPlaylistActionRows(playlist, safePage, totalPages) {
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`pl:play:${playlist.id}:normal`)
      .setLabel('Play All')
      .setEmoji('▶️')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`pl:play:${playlist.id}:shuffle`)
      .setLabel('Shuffle Play')
      .setEmoji('🔀')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`pl:addcur:${playlist.id}`)
      .setLabel('Add Playing Song')
      .setEmoji('➕')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`pl:like:${playlist.id}`)
      .setLabel(`Like (${playlist.likes_count})`)
      .setEmoji('❤️')
      .setStyle(ButtonStyle.Secondary)
  );

  const rows = [row1];
  if (totalPages > 1) {
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`pl:page:${playlist.id}:${safePage - 1}`)
          .setLabel('Previous')
          .setEmoji('⬅️')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(safePage <= 1),
        new ButtonBuilder()
          .setCustomId(`pl:page:${playlist.id}:${safePage + 1}`)
          .setLabel('Next')
          .setEmoji('➡️')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(safePage >= totalPages)
      )
    );
  }
  return rows;
}
