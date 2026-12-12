import { AttachmentBuilder } from 'discord.js';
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
 *  - Maintains strictly AT MOST ONE player HUD message inside the Voice Channel's built-in chat
 *    AND AT MOST ONE player HUD message in the command text channel (if distinct from VC & #noobify-requests).
 *  - Constantly ticks every 10 seconds to update the live progress bar, timestamps, filter, volume,
 *    Up Next, and buttons IN-PLACE with ZERO image flicker!
 *  - Deletes the old HUD message whenever moving to a new channel or pulling to the bottom via /nowplaying.
 *  - Also updates the Discord Voice Channel Sidebar Status (`PUT /channels/:id/voice-status`).
 */
export class LiveHudController {
  constructor(player) {
    this.player = player;
    this.vcSlot = { channelId: null, message: null, trackKey: null };
    this.textSlot = { channelId: null, message: null, trackKey: null };
    this.ticker = null;
    this.isUpdating = false;
    this.pendingRefresh = false;
    this.lastVoiceStatusAt = 0;
    this.lastVoiceStatusText = '';
    this.cachedCardKey = null;
    this.cachedCardBuffer = null;
  }

  startTicker() {
    if (this.ticker) return;
    this.ticker = setInterval(() => {
      if (!this.player.current || this.player.isPaused()) return;
      this.refresh({ forceCard: false }).catch(() => {});
    }, 10_000);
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

  async deleteSlotMessage(slot) {
    if (slot.message) {
      await slot.message.delete().catch(() => {});
      slot.message = null;
      slot.trackKey = null;
    }
  }

  async syncSlot(slot, targetChannelId, { forceCard = false, moveToBottom = false } = {}) {
    if (!targetChannelId || !this.player.client) {
      await this.deleteSlotMessage(slot);
      slot.channelId = null;
      return;
    }

    // If channel changed (e.g. bot moved to another Voice Channel), delete old HUD first!
    if (slot.channelId && slot.channelId !== targetChannelId) {
      await this.deleteSlotMessage(slot);
    }
    slot.channelId = targetChannelId;

    const channel = await this.player.client.channels.fetch(targetChannelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    // If nothing is currently playing: update to standby in 24/7 mode, or delete cleanly
    if (!this.player.current) {
      if (this.player.mode247 && slot.message) {
        await slot.message.edit(buildStandbyHudPayload(this.player)).catch(() => {
          slot.message = null;
        });
      } else {
        await this.deleteSlotMessage(slot);
      }
      return;
    }

    const trackKey = this.getTrackKey();
    const needsNewImage = forceCard || !slot.message || slot.trackKey !== trackKey || moveToBottom;

    let payload;
    if (needsNewImage) {
      const pngBuffer = await this.getCardBuffer(trackKey, forceCard);
      const attachment = new AttachmentBuilder(pngBuffer, { name: 'noobify-nowplaying.png' });
      const { embeds, components } = buildNowPlayingEmbedAndComponents(this.player);
      payload = { embeds, files: [attachment], attachments: [], components };
    } else {
      // Flicker-free in-place edit: keeps existing attached PNG while updating progress bar & controls!
      payload = buildNowPlayingEmbedAndComponents(this.player);
    }

    // Pull to bottom of chat (e.g. /nowplaying): delete old HUD first so ONLY ONE exists!
    if (moveToBottom && slot.message) {
      await this.deleteSlotMessage(slot);
    }

    if (slot.message) {
      try {
        await slot.message.edit(payload);
        slot.trackKey = trackKey;
        return;
      } catch {
        // Message was manually deleted by a user -> recreate cleanly below
        slot.message = null;
      }
    }

    try {
      // Always include PNG attachment when creating a brand-new message
      if (!payload.files) {
        const pngBuffer = await this.getCardBuffer(trackKey, false);
        const attachment = new AttachmentBuilder(pngBuffer, { name: 'noobify-nowplaying.png' });
        payload = { ...payload, files: [attachment], attachments: [] };
      }
      slot.message = await channel.send(payload);
      slot.trackKey = trackKey;
    } catch {
      // Missing SendMessages / EmbedLinks permissions in this channel — silently skip
    }
  }

  /**
   * Updates Discord's native Voice Channel Sidebar Status (`🎵 Song — Artist [01:23 / 03:45]`).
   */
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
      // Bot may not have SetVoiceChannelStatus permission — ignore cleanly
    }
  }

  async refresh({ forceCard = false, moveToBottomChannelId = null, forceVoiceStatus = false } = {}) {
    if (this.isUpdating) {
      this.pendingRefresh = true;
      return;
    }
    this.isUpdating = true;

    try {
      const settings = db.getGuildSettings(this.player.guildId);
      const vcId = this.player.voiceChannelId;
      const reqChannelId = settings.request_channel_id;

      // Surface 1: Always update the live HUD inside the Voice Channel's built-in chat!
      if (vcId) {
        await this.syncSlot(this.vcSlot, vcId, {
          forceCard,
          moveToBottom: moveToBottomChannelId === vcId,
        });
      }

      // Surface 2: Update the command text channel ONLY if distinct from VC chat and #noobify-requests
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

      // Surface 3: Native Discord Voice Channel Sidebar Status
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
        setTimeout(() => this.refresh().catch(() => {}), 350);
      }
    }
  }

  async cleanup({ clearMessages = true } = {}) {
    this.stopTicker();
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
