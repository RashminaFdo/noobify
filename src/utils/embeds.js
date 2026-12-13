import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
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
 * 3-to-4 Row Interactive Player Controller attached to Now Playing & #noobify-requests HUD:
 *   Row 1: Core Transport (Prev, Pause/Resume, Skip, Stop, Loop)
 *   Row 2: Quick Audio & Queue (-15% Vol, +15% Vol, +15s, Shuffle, Autoplay)
 *   Row 3: Tools & Sharing (Lyrics, Filters, Save, Copy Link, 24/7)
 *   Row 4: Dynamic Up-Next Queue Dropdown (shown whenever queue.length > 0)
 */
export function buildPlayerControlRows(player) {
  const paused = player.isPaused();
  const loopLabel =
    player.loopMode === 'track'
      ? 'Loop: 1'
      : player.loopMode === 'queue'
        ? 'Loop: All'
        : 'Loop';

  // Row 1 — Core Playback Transport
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

  // Row 2 — Quick Audio, Seek & Queue Controls
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('player:voldown')
      .setEmoji('🔉')
      .setLabel('-15%')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(player.volume <= 0),
    new ButtonBuilder()
      .setCustomId('player:volup')
      .setEmoji('🔊')
      .setLabel('+15%')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(player.volume >= 200),
    new ButtonBuilder()
      .setCustomId('player:fwd15')
      .setEmoji('⏩')
      .setLabel('+15s')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(Boolean(player.current?.isLive)),
    new ButtonBuilder()
      .setCustomId('player:shuffle')
      .setEmoji('🔀')
      .setLabel('Shuffle')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(player.queue.length < 2),
    new ButtonBuilder()
      .setCustomId('player:autoplay')
      .setEmoji('♾️')
      .setLabel(player.autoplay ? 'Auto: ON' : 'Autoplay')
      .setStyle(player.autoplay ? ButtonStyle.Success : ButtonStyle.Secondary)
  );

  // Row 3 — Lyrics, Filters, Playlist Save, Copy Link & 24/7
  const row3 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('player:lyrics')
      .setEmoji('🎤')
      .setLabel('Lyrics')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('player:filters')
      .setEmoji('🎛️')
      .setLabel(player.filterKey === 'off' ? 'Filters' : truncate(`FX: ${player.filterKey}`, 20))
      .setStyle(player.filterKey === 'off' ? ButtonStyle.Secondary : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('player:save')
      .setEmoji('➕')
      .setLabel('Save')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('player:copylink')
      .setEmoji('🔗')
      .setLabel('Copy Link')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('player:247')
      .setEmoji('🌙')
      .setLabel(player.mode247 ? '24/7 ON' : '24/7')
      .setStyle(player.mode247 ? ButtonStyle.Success : ButtonStyle.Secondary)
  );

  const rows = [row1, row2, row3];

  // Row 4 — Interactive Up-Next Queue Dropdown (shows up to next 25 queued songs!)
  if (player.queue.length > 0) {
    const queueOptions = player.queue.slice(0, 25).map((t, idx) => ({
      label: truncate(`#${idx + 1} ${t.title || 'Untitled'}`, 100),
      description: truncate(
        `${t.artist || 'Unknown'} • ${t.isLive ? 'LIVE' : formatDuration(t.durationSec)}`,
        100
      ),
      value: String(idx),
    }));

    const queueMenu = new StringSelectMenuBuilder()
      .setCustomId('select:hud_queue')
      .setPlaceholder(
        truncate(`📜 Up Next (${player.queue.length} songs) — Jump, rearrange, or save...`, 150)
      )
      .addOptions(queueOptions);

    rows.push(new ActionRowBuilder().addComponents(queueMenu));
  }

  return rows;
}

/**
 * Ephemeral Track Action Panel opened when a user selects any queued song from the HUD Up-Next dropdown.
 */
export function buildQueueTrackActionPanel(player, idx) {
  const track = player.queue[idx];
  if (!track) {
    return {
      embeds: [buildErrorEmbed('That song is no longer at that position in the queue.')],
      components: [],
    };
  }

  const badge = SOURCE_BADGES[track.source] || SOURCE_BADGES.other;
  const embed = new EmbedBuilder()
    .setColor(BRAND.COLORS.CYAN)
    .setTitle(`📜 Queued #${idx + 1} of ${player.queue.length}`)
    .setDescription(
      `**[${truncate(track.title, 85)}](${track.url || 'https://youtube.com'})**\n` +
        `${badge.emoji} ${track.artist || 'Unknown'} • ⏱️ \`${track.isLive ? 'LIVE' : formatDuration(track.durationSec)}\`\n` +
        `👤 Requested by **${track.requestedBy?.tag || 'Noobverse Member'}**`
    )
    .setFooter({ text: 'Choose an action below — only visible to you • Noobify' });

  if (track.thumbnail) {
    embed.setThumbnail(track.thumbnail);
  }

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`qtrack:playnow:${idx}`)
      .setEmoji('▶️')
      .setLabel('Play Now')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`qtrack:playnext:${idx}`)
      .setEmoji('⬆️')
      .setLabel('Play Next')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(idx === 0),
    new ButtonBuilder()
      .setCustomId(`qtrack:up:${idx}`)
      .setEmoji('🔼')
      .setLabel('Move Up')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(idx === 0),
    new ButtonBuilder()
      .setCustomId(`qtrack:down:${idx}`)
      .setEmoji('🔽')
      .setLabel('Move Down')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(idx >= player.queue.length - 1),
    new ButtonBuilder()
      .setCustomId(`qtrack:remove:${idx}`)
      .setEmoji('🗑️')
      .setLabel('Remove')
      .setStyle(ButtonStyle.Danger)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`qtrack:save:${idx}`)
      .setEmoji('➕')
      .setLabel('Add to Playlist')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`qtrack:copylink:${idx}`)
      .setEmoji('🔗')
      .setLabel('Copy Link')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('qtrack:saveall:0')
      .setEmoji('💾')
      .setLabel(`Save Full Queue (${player.queue.length + (player.current ? 1 : 0)})`)
      .setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row1, row2] };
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
