import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { BRAND } from '../config/constants.js';
import { buildProgressBar } from '../utils/time.js';
import { fetchLyrics, getActiveLrcIndex } from './lyricsService.js';

/**
 * Manages active Live Synced Karaoke Lyrics sessions per guild.
 * Synchronizes directly to GuildPlayer.getCurrentPlaybackMs() (including seek & tempo filters!)
 * while guarding Discord's rate limit (>= 2200ms between edits).
 */
class LiveLyricsController {
  constructor() {
    this.sessions = new Map(); // guildId -> { timer, message, trackUrl, lastEditAt, lastLineIdx }
  }

  stop(guildId, reason = null) {
    const session = this.sessions.get(guildId);
    if (!session) return false;
    clearInterval(session.timer);
    this.sessions.delete(guildId);

    if (reason && session.message) {
      const doneEmbed = new EmbedBuilder()
        .setColor(BRAND.COLORS.DARK)
        .setTitle('🎤 Live Lyrics Ended')
        .setDescription(reason)
        .setFooter({ text: 'Noobify Live Karaoke • Powered by LRCLIB.net' });
      session.message.edit({ embeds: [doneEmbed], components: [] }).catch(() => {});
    }
    return true;
  }

  async start(player, messageOrInteraction) {
    const guildId = player.guildId;
    const track = player.current;
    if (!track) {
      throw new Error('Nothing is currently playing.');
    }

    // Stop any previous live lyrics session in this guild
    this.stop(guildId);

    const lyrics = await fetchLyrics(track.title, track.artist, track.durationSec);
    if (!lyrics.found) {
      throw new Error(`Could not find lyrics for **${track.title}**.`);
    }

    const renderPayload = (currentMs, activeIdx) => {
      const lines = lyrics.synced ? lyrics.syncedLines : lyrics.plainLines.map((text, idx) => ({
        timeMs: track.durationSec > 0 ? Math.floor((idx / Math.max(1, lyrics.plainLines.length)) * track.durationSec * 1000) : idx * 4000,
        text,
      }));

      const idx = Math.max(0, Math.min(lines.length - 1, activeIdx < 0 ? 0 : activeIdx));
      const start = Math.max(0, idx - 2);
      const end = Math.min(lines.length, idx + 5);

      const formatted = [];
      for (let i = start; i < end; i++) {
        const lineText = lines[i].text || '♪';
        if (i === idx) {
          formatted.push(`### ▶ 🎤 ${lineText}`);
        } else if (i < idx) {
          formatted.push(`-# ${lineText}`);
        } else {
          formatted.push(`${lineText}`);
        }
      }

      const modeTag = lyrics.synced ? '⚡ Real-Time Synced LRC' : '📜 Auto-Scroll Estimate';
      const embed = new EmbedBuilder()
        .setColor(BRAND.COLORS.CYAN)
        .setAuthor({ name: `NOOBIFY LIVE KARAOKE  •  ${modeTag}` })
        .setTitle(`🎶 ${lyrics.trackName}${lyrics.artistName ? ` — ${lyrics.artistName}` : ''}`)
        .setDescription(
          `${formatted.join('\n')}\n\n${buildProgressBar(currentMs, track.durationSec || lyrics.durationSec, 18)}`
        )
        .setFooter({
          text: `Source: ${lyrics.source} • Filter: ${player.filterKey.toUpperCase()} • Auto-updating live`,
        });

      if (track.thumbnail) embed.setThumbnail(track.thumbnail);

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`lyrics:stop:${guildId}`)
          .setLabel('Stop Live Lyrics')
          .setEmoji('⏹️')
          .setStyle(ButtonStyle.Danger)
      );

      return { embeds: [embed], components: [row] };
    };

    const initialMs = player.getCurrentPlaybackMs();
    const initialIdx = lyrics.synced
      ? getActiveLrcIndex(lyrics.syncedLines, initialMs)
      : Math.floor(
          (initialMs / Math.max(1, (track.durationSec || 180) * 1000)) * lyrics.plainLines.length
        );

    const payload = renderPayload(initialMs, initialIdx);
    let msg;
    if (typeof messageOrInteraction.editReply === 'function') {
      msg = await messageOrInteraction.editReply(payload);
    } else {
      msg = await messageOrInteraction.send(payload);
    }

    const session = {
      message: msg,
      trackUrl: track.url,
      lastEditAt: Date.now(),
      lastLineIdx: initialIdx,
      timer: null,
    };

    session.timer = setInterval(async () => {
      // Stop if track changed or stopped
      if (!player.current || player.current.url !== session.trackUrl) {
        this.stop(guildId, `Finished live lyrics for **${track.title}**.`);
        return;
      }
      if (player.isPaused()) return;

      const now = Date.now();
      if (now - session.lastEditAt < 2200) return; // Discord rate-limit guard

      const currentMs = player.getCurrentPlaybackMs();
      const nextIdx = lyrics.synced
        ? getActiveLrcIndex(lyrics.syncedLines, currentMs)
        : Math.floor(
            (currentMs / Math.max(1, (track.durationSec || 180) * 1000)) * lyrics.plainLines.length
          );

      // Update when active line advances OR every 8 seconds to refresh progress bar
      if (nextIdx !== session.lastLineIdx || now - session.lastEditAt >= 8000) {
        session.lastLineIdx = nextIdx;
        session.lastEditAt = now;
        try {
          await session.message.edit(renderPayload(currentMs, nextIdx));
        } catch {
          // Message deleted or permissions revoked
          this.stop(guildId);
        }
      }
    }, 1000);

    this.sessions.set(guildId, session);
    return lyrics;
  }
}

export const liveLyricsController = new LiveLyricsController();
