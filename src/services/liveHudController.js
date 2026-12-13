import { AttachmentBuilder, MessageFlags } from 'discord.js';
import { AUDIO_FILTERS } from '../config/constants.js';
import { db } from './database.js';
import {
  buildNowPlayingEmbedAndComponents,
  buildStandbyHudPayload,
} from '../utils/embeds.js';
import { generateNowPlayingCard } from '../utils/nowPlayingCard.js';
import { formatDuration, formatTimestampMs, truncate } from '../utils/time.js';

/**
 * Unified Single-Interface Live HUD Controller:
 *  - Maintains strictly AT MOST ONE live player HUD in the Voice Channel's built-in chat
 *    AND AT MOST ONE in the command text channel (if distinct from VC & #noobify-requests).
 *  - Two-Phase Instant Render:
 *      Phase 1 (<100ms): Immediately shows/updates the live embed + compact 2-row buttons!
 *      Phase 2 (background): Renders the Cyber-Neon @resvg PNG card without blocking audio
 *      and upgrades the exact same message in-place!
 *  - NEVER deletes the HUD into thin air when a song finishes — keeps a clean Standby card
 *    with Replay & 24/7 buttons until Noobify actually disconnects from voice!
 */
export class LiveHudController {
  constructor(player) {
    this.player = player;
    this.vcSlot = { channelId: null, message: null, trackKey: null, hasCard: false };
    this.textSlot = { channelId: null, message: null, trackKey: null, hasCard: false };
    this.ticker = null;
    this.isUpdating = false;
    this.pendingRefresh = false;
    this.pendingMoveToBottomChannelId = null;
    this.lastVoiceStatusAt = 0;
    this.lastVoiceStatusText = '';
    this.cachedCardKey = null;
    this.cachedCardBuffer = null;
    this.cardRenderInFlight = null;
    this.bumpTimer = null;
  }

  startTicker() {
    if (this.ticker) return;
    this.ticker = setInterval(() => {
      if (!this.player.current || this.player.isPaused()) return;
      this.refresh({ forceCard: false }).catch(() => {});
    }, 5_000);
  }

  /**
   * Keeps the single Live Player HUD pinned at the very bottom of Voice Chat
   * after every message, slash command, or interface button click (silent & debounced).
   */
  scheduleBumpToBottom(channelId, delayMs = 1200) {
    if (!channelId || (!this.player.current && !this.vcSlot.message)) return;
    if (this.bumpTimer) clearTimeout(this.bumpTimer);
    this.bumpTimer = setTimeout(() => {
      this.bumpTimer = null;
      if (this.player.current || this.vcSlot.message) {
        this.refresh({ moveToBottomChannelId: channelId }).catch(() => {});
      }
    }, delayMs);
  }

  stopTicker() {
    if (this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  getTrackKey() {
    const t = this.player.current;
    if (!t) return null;
    return `${t.url || ''}|${t.title || ''}`;
  }

  async getCardBuffer(trackKey, forceRegenerate = false) {
    if (!forceRegenerate && this.cachedCardKey === trackKey && this.cachedCardBuffer) {
      return this.cachedCardBuffer;
    }
    const p = this.player;
    if (!p.current) return null;
    const png = await generateNowPlayingCard({
      track: p.current,
      currentMs: p.getCurrentPlaybackMs(),
      volume: p.volume,
      filterKey: p.filterKey,
      loopMode: p.loopMode,
      mode247: p.mode247,
      autoplay: p.autoplay,
      paused: p.isPaused(),
      queueLength: p.queue.length,
    });
    this.cachedCardKey = trackKey;
    this.cachedCardBuffer = png;
    return png;
  }

  scheduleBackgroundCardUpgrade(trackKey) {
    if (this.cardRenderInFlight === trackKey) return;
    this.cardRenderInFlight = trackKey;

    setTimeout(async () => {
      try {
        if (this.getTrackKey() !== trackKey) return;
        const pngBuffer = await this.getCardBuffer(trackKey, false);
        if (!pngBuffer || this.getTrackKey() !== trackKey) return;

        for (const slot of [this.vcSlot, this.textSlot]) {
          if (!slot.message || slot.trackKey !== trackKey || slot.hasCard) continue;
          const attachment = new AttachmentBuilder(pngBuffer, { name: 'noobify-nowplaying.png' });
          const { embeds, components } = buildNowPlayingEmbedAndComponents(this.player, {
            useAttachedCard: true,
          });
          await slot.message
            .edit({ embeds, files: [attachment], attachments: [], components })
            .then(() => {
              slot.hasCard = true;
            })
            .catch(() => {});
        }
      } finally {
        if (this.cardRenderInFlight === trackKey) {
          this.cardRenderInFlight = null;
        }
      }
    }, 350);
  }

  async deleteSlotMessage(slot) {
    if (slot.message) {
      await slot.message.delete().catch(() => {});
      slot.message = null;
      slot.trackKey = null;
      slot.hasCard = false;
    }
  }

  async syncSlot(slot, targetChannelId, { forceCard = false, moveToBottom = false } = {}) {
    if (!targetChannelId || !this.player.client) {
      await this.deleteSlotMessage(slot);
      slot.channelId = null;
      return;
    }

    if (slot.channelId && slot.channelId !== targetChannelId) {
      await this.deleteSlotMessage(slot);
    }
    slot.channelId = targetChannelId;

    const channel = await this.player.client.channels.fetch(targetChannelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    // When idle/finished while still in voice: NEVER vanish! Keep Standby HUD (and bump to bottom if requested).
    if (!this.player.current) {
      if (slot.message) {
        if (moveToBottom) {
          await this.deleteSlotMessage(slot);
          try {
            slot.message = await channel.send({
              ...buildStandbyHudPayload(this.player),
              flags: MessageFlags.SuppressNotifications,
            });
          } catch {
            // ignore missing permissions
          }
        } else {
          await slot.message.edit(buildStandbyHudPayload(this.player)).catch(() => {
            slot.message = null;
          });
        }
        slot.trackKey = null;
        slot.hasCard = false;
      }
      return;
    }

    const trackKey = this.getTrackKey();
    const isNewTrack = slot.trackKey !== trackKey;
    const hasCachedPng = this.cachedCardKey === trackKey && Boolean(this.cachedCardBuffer);

    if (moveToBottom && slot.message) {
      await this.deleteSlotMessage(slot);
    }

    // Build instant payload:
    // - If PNG is already cached and (new track or forced or new message): attach it right away
    // - If PNG is NOT cached yet: post/edit instant thumbnail embed (<100ms!) & upgrade in background!
    let payload;
    let willHaveCard = slot.hasCard && !isNewTrack && !moveToBottom;

    if (hasCachedPng && (isNewTrack || forceCard || !slot.message || !slot.hasCard)) {
      const attachment = new AttachmentBuilder(this.cachedCardBuffer, { name: 'noobify-nowplaying.png' });
      const { embeds, components } = buildNowPlayingEmbedAndComponents(this.player, {
        useAttachedCard: true,
      });
      payload = { embeds, files: [attachment], attachments: [], components };
      willHaveCard = true;
    } else if (willHaveCard && slot.message) {
      // Routine 10s progress tick or filter/volume change: flicker-free edit keeping attached PNG!
      payload = buildNowPlayingEmbedAndComponents(this.player, { useAttachedCard: true });
    } else {
      // Phase 1 Instant HUD (no blocking SVG render!)
      const { embeds, components } = buildNowPlayingEmbedAndComponents(this.player, {
        useAttachedCard: false,
      });
      payload = { embeds, attachments: [], components };
      willHaveCard = false;
    }

    if (slot.message) {
      try {
        await slot.message.edit(payload);
        slot.trackKey = trackKey;
        slot.hasCard = willHaveCard;
        if (!willHaveCard) this.scheduleBackgroundCardUpgrade(trackKey);
        return;
      } catch {
        slot.message = null;
        slot.hasCard = false;
      }
    }

    try {
      slot.message = await channel.send({
        ...payload,
        flags: MessageFlags.SuppressNotifications,
      });
      slot.trackKey = trackKey;
      slot.hasCard = willHaveCard;
      if (!willHaveCard) this.scheduleBackgroundCardUpgrade(trackKey);
    } catch {
      // Missing SendMessages / EmbedLinks permissions — silently ignore
    }
  }

  async syncVoiceChannelStatus(force = false) {
    const vcId = this.player.voiceChannelId;
    if (!vcId || !this.player.client?.rest) return;

    const now = Date.now();
    if (!force && now - this.lastVoiceStatusAt < 25_000) return;

    let statusText = '';
    if (this.player.current) {
      const t = this.player.current;
      const cur = t.isLive ? 'LIVE' : formatTimestampMs(this.player.getCurrentPlaybackMs());
      const tot = t.isLive ? '24/7' : formatDuration(t.durationSec);
      const fx =
        this.player.filterKey !== 'off'
          ? ` • ${AUDIO_FILTERS[this.player.filterKey]?.emoji || '🎛️'} ${this.player.filterKey}`
          : '';
      const prefix = this.player.isPaused() ? '⏸️' : '🎵';
      statusText = truncate(`${prefix} ${t.title} [${cur}/${tot}]${fx}`, 120);
    } else if (this.player.mode247) {
      statusText = '🌙 Noobify 24/7 Ready (/play)';
    }

    if (!force && statusText === this.lastVoiceStatusText) return;
    this.lastVoiceStatusAt = now;
    this.lastVoiceStatusText = statusText;

    try {
      await this.player.client.rest.put(`/channels/${vcId}/voice-status`, {
        body: { status: statusText },
      });
    } catch {
      // Ignore if bot lacks SetVoiceChannelStatus
    }
  }

  async refresh({ forceCard = false, moveToBottomChannelId = null, forceVoiceStatus = false } = {}) {
    if (this.isUpdating) {
      this.pendingRefresh = true;
      if (moveToBottomChannelId) {
        this.pendingMoveToBottomChannelId = moveToBottomChannelId;
      }
      return;
    }
    this.isUpdating = true;

    try {
      const settings = db.getGuildSettings(this.player.guildId);
      const vcId = this.player.voiceChannelId;
      const reqChannelId = settings.request_channel_id;

      if (vcId) {
        await this.syncSlot(this.vcSlot, vcId, {
          forceCard,
          moveToBottom: moveToBottomChannelId === vcId,
        });
      }

      const textId =
        this.player.textChannelId &&
        this.player.textChannelId !== vcId &&
        this.player.textChannelId !== reqChannelId &&
        this.player.announceTracks
          ? this.player.textChannelId
          : null;

      if (textId) {
        await this.syncSlot(this.textSlot, textId, {
          forceCard,
          moveToBottom: moveToBottomChannelId === textId,
        });
      } else if (this.textSlot.message) {
        await this.deleteSlotMessage(this.textSlot);
      }

      await this.syncVoiceChannelStatus(forceVoiceStatus);

      if (this.player.current) {
        this.startTicker();
      } else {
        this.stopTicker();
      }
    } finally {
      this.isUpdating = false;
      if (this.pendingRefresh) {
        this.pendingRefresh = false;
        const nextMoveChannelId = this.pendingMoveToBottomChannelId;
        this.pendingMoveToBottomChannelId = null;
        setTimeout(
          () => this.refresh({ moveToBottomChannelId: nextMoveChannelId }).catch(() => {}),
          350
        );
      }
    }
  }

  async cleanup({ clearMessages = true } = {}) {
    this.stopTicker();
    if (this.bumpTimer) {
      clearTimeout(this.bumpTimer);
      this.bumpTimer = null;
    }
    if (clearMessages) {
      await Promise.all([
        this.deleteSlotMessage(this.vcSlot),
        this.deleteSlotMessage(this.textSlot),
      ]);
    }
    if (this.player.voiceChannelId && this.player.client?.rest) {
      await this.player.client.rest
        .put(`/channels/${this.player.voiceChannelId}/voice-status`, { body: { status: '' } })
        .catch(() => {});
    }
  }
}
