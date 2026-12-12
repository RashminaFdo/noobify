import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  VoiceConnectionStatus,
  createAudioPlayer,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';
import { AUDIO_FILTERS } from '../config/constants.js';
import { db } from './database.js';
import { createTrackResource, computeLogVolume } from './streamFactory.js';
import { fetchRelatedTracks, resolvePlayableUrl } from './resolver.js';
import { buildNowPlayingPayload } from '../utils/embeds.js';
import { liveLyricsController } from './liveLyricsController.js';

export class GuildPlayer {
  constructor(guildId, client) {
    this.guildId = guildId;
    this.client = client;

    const settings = db.getGuildSettings(guildId);
    this.mode247 = Boolean(settings.mode_247);
    this.autoplay = Boolean(settings.autoplay);
    this.volume = Number(settings.default_volume || 100);
    this.announceTracks = Boolean(settings.announce_tracks ?? 1);

    this.connection = null;
    this.voiceChannelId = null;
    this.textChannelId = settings.text_channel_id_247 || null;

    this.audioPlayer = createAudioPlayer({
      behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
    });

    this.current = null;
    this.queue = [];
    this.history = [];
    this.loopMode = 'off'; // 'off' | 'track' | 'queue'
    this.filterKey = 'off';

    this.activeResource = null;
    this.activeCleanup = null;
    this.baseSeekMs = 0;
    this.trackStartedAt = 0;
    this.isTransitioning = false;

    this.nowPlayingMessage = null;
    this.idleDisconnectTimer = null;
    this.sleepTimer = null;
    this.sleepTimerEndsAt = null;
    this.voteSkipSet = new Set();
    this.onRequestChannelRefresh = null;

    this.audioPlayer.on(AudioPlayerStatus.Idle, () => {
      if (this.isTransitioning) return;
      this.handleTrackFinished().catch((err) => {
        console.error(`[GuildPlayer ${this.guildId}] Idle handler error:`, err);
      });
    });

    this.audioPlayer.on('error', (err) => {
      console.error(`[GuildPlayer ${this.guildId}] AudioPlayer error:`, err.message);
      this.cleanupCurrentStream();
      if (!this.isTransitioning) {
        this.handleTrackFinished(true).catch(() => {});
      }
    });
  }

  cleanupCurrentStream() {
    if (this.activeCleanup) {
      try {
        this.activeCleanup();
      } catch {
        // ignore
      }
      this.activeCleanup = null;
    }
    this.activeResource = null;
  }

  async connect(voiceChannel, textChannelId = null) {
    if (textChannelId) this.textChannelId = textChannelId;

    if (
      this.connection &&
      this.connection.state.status !== VoiceConnectionStatus.Destroyed &&
      this.voiceChannelId === voiceChannel.id
    ) {
      return this.connection;
    }

    if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      this.connection.destroy();
    }

    this.voiceChannelId = voiceChannel.id;
    const connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: voiceChannel.guild.id,
      adapterCreator: voiceChannel.guild.voiceAdapterCreator,
      selfDeaf: true,
    });

    this.connection = connection;
    connection.subscribe(this.audioPlayer);

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        if (this.mode247) {
          // 24/7 Always-On Auto-Rejoin!
          setTimeout(() => this.rejoin247IfNeeded(), 4000);
        } else {
          this.destroy();
        }
      }
    });

    await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    this.cancelIdleDisconnect();
    return connection;
  }

  async rejoin247IfNeeded() {
    const settings = db.getGuildSettings(this.guildId);
    if (!settings.mode_247 || !settings.voice_channel_id_247) return;
    try {
      const guild = await this.client.guilds.fetch(this.guildId);
      const vc = await guild.channels.fetch(settings.voice_channel_id_247);
      if (vc && vc.isVoiceBased()) {
        await this.connect(vc, settings.text_channel_id_247);
        console.log(`[24/7] Rejoined #${vc.name} in ${guild.name}`);
      }
    } catch (err) {
      console.error(`[24/7] Failed to rejoin in guild ${this.guildId}:`, err.message);
    }
  }

  getCurrentPlaybackMs() {
    if (!this.current) return 0;
    const tempo = AUDIO_FILTERS[this.filterKey]?.tempoMultiplier || 1.0;
    const elapsed = this.activeResource ? this.activeResource.playbackDuration * tempo : 0;
    const pos = Math.floor(this.baseSeekMs + elapsed);
    if (this.current.durationSec > 0) {
      return Math.min(pos, this.current.durationSec * 1000);
    }
    return pos;
  }

  isPaused() {
    return this.audioPlayer.state.status === AudioPlayerStatus.Paused;
  }

  isPlaying() {
    return (
      this.audioPlayer.state.status === AudioPlayerStatus.Playing ||
      this.audioPlayer.state.status === AudioPlayerStatus.Buffering
    );
  }

  enqueue(tracks, { playNext = false, shuffle = false } = {}) {
    const items = Array.isArray(tracks) ? [...tracks] : [tracks];
    if (shuffle && items.length > 1) {
      for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [items[i], items[j]] = [items[j], items[i]];
      }
    }

    if (playNext) {
      this.queue.unshift(...items);
    } else {
      this.queue.push(...items);
    }

    if (!this.current && !this.isTransitioning) {
      return this.playNextTrack();
    }
    this.notifyRequestChannel();
    return Promise.resolve(this.current);
  }

  async playTrack(track, seekSec = 0, { announce = true } = {}) {
    this.isTransitioning = true;
    this.cancelIdleDisconnect();
    this.voteSkipSet.clear();
    this.cleanupCurrentStream();

    try {
      const { resource, cleanup } = await createTrackResource(track, {
        seekSec,
        filterKey: this.filterKey,
        volume: this.volume,
      });

      this.current = track;
      this.activeResource = resource;
      this.activeCleanup = cleanup;
      this.baseSeekMs = Math.max(0, Math.floor(seekSec * 1000));
      this.trackStartedAt = Date.now();

      this.audioPlayer.play(resource);
      this.isTransitioning = false;

      // Prefetch next track in background for instant gapless transition
      if (this.queue[0] && !this.queue[0].resolvedUrl && !this.queue[0].isDirect) {
        resolvePlayableUrl(this.queue[0]).catch(() => {});
      }

      if (announce && this.announceTracks && this.textChannelId) {
        this.sendNowPlayingAnnouncement().catch(() => {});
      }
      this.notifyRequestChannel();
      return track;
    } catch (err) {
      this.isTransitioning = false;
      console.error(`[GuildPlayer ${this.guildId}] Failed to play "${track.title}":`, err.message);
      this.current = null;
      if (this.queue.length > 0) {
        return this.playNextTrack();
      }
      throw err;
    }
  }

  async playNextTrack() {
    if (this.queue.length === 0) {
      await this.handleEmptyQueue();
      return null;
    }
    const next = this.queue.shift();
    return this.playTrack(next, 0, { announce: true });
  }

  async handleTrackFinished(wasError = false) {
    const finished = this.current;
    this.cleanupCurrentStream();
    liveLyricsController.stop(this.guildId);

    if (finished && !wasError) {
      // Log to listening_history for /musicstats & /leaderboard
      if (finished.requestedBy?.id && finished.requestedBy.id !== 'autoplay') {
        const listenedSec = Math.min(
          finished.durationSec || 180,
          Math.max(15, Math.round((Date.now() - this.trackStartedAt) / 1000))
        );
        db.recordListening({
          guildId: this.guildId,
          userId: finished.requestedBy.id,
          userTag: finished.requestedBy.tag || 'Noobverse Member',
          trackTitle: finished.title,
          trackArtist: finished.artist,
          trackUrl: finished.url,
          trackSource: finished.source,
          durationSec: listenedSec,
        });
      }

      if (this.loopMode === 'track') {
        return this.playTrack(finished, 0, { announce: false });
      }

      this.history.unshift(finished);
      if (this.history.length > 50) this.history.pop();

      if (this.loopMode === 'queue') {
        this.queue.push(finished);
      }
    }

    this.current = null;

    if (this.queue.length > 0) {
      return this.playNextTrack();
    }

    // Queue empty: check Autoplay or 24/7 Fallback Playlist
    if (this.autoplay && finished) {
      const seen = new Set([finished.url, ...this.history.slice(0, 15).map((t) => t.url)]);
      const related = await fetchRelatedTracks(finished, seen);
      if (related.length > 0) {
        this.queue.push(...related.slice(0, 5));
        return this.playNextTrack();
      }
    }

    await this.handleEmptyQueue();
  }

  async handleEmptyQueue() {
    // If 24/7 mode has a configured fallback playlist, keep the vibes going!
    if (this.mode247) {
      const settings = db.getGuildSettings(this.guildId);
      if (settings.fallback_playlist_id) {
        const tracks = db.getPlaylistTracks(settings.fallback_playlist_id);
        if (tracks.length > 0) {
          const mapped = tracks.map((t) => ({
            title: t.title,
            artist: t.artist,
            durationSec: t.duration_sec,
            url: t.url,
            streamQuery: t.stream_query,
            thumbnail: t.thumbnail,
            source: t.source,
            requestedBy: { id: '247', tag: '24/7 Fallback Playlist' },
          }));
          return this.enqueue(mapped, { shuffle: true });
        }
      }
      this.notifyRequestChannel();
      return; // Stay in VC forever in 24/7 mode!
    }

    this.notifyRequestChannel();
    this.scheduleIdleDisconnect();
  }

  scheduleIdleDisconnect(ms = 3 * 60 * 1000) {
    if (this.mode247) return;
    this.cancelIdleDisconnect();
    this.idleDisconnectTimer = setTimeout(() => {
      if (!this.current && this.queue.length === 0 && !this.mode247) {
        this.destroy();
      }
    }, ms);
  }

  cancelIdleDisconnect() {
    if (this.idleDisconnectTimer) {
      clearTimeout(this.idleDisconnectTimer);
      this.idleDisconnectTimer = null;
    }
  }

  handleVoiceChannelEmpty(isEmpty) {
    if (this.mode247) {
      // Paid-tier feature for FREE: stay in VC even when everyone leaves!
      this.cancelIdleDisconnect();
      return;
    }
    if (isEmpty) {
      this.scheduleIdleDisconnect(2 * 60 * 1000);
    } else {
      this.cancelIdleDisconnect();
    }
  }

  // =========================================================================
  // PLAYBACK CONTROLS
  // =========================================================================

  togglePause() {
    if (this.isPaused()) {
      this.audioPlayer.unpause();
      this.notifyRequestChannel();
      return false;
    }
    this.audioPlayer.pause();
    this.notifyRequestChannel();
    return true;
  }

  pause() {
    this.audioPlayer.pause();
    this.notifyRequestChannel();
  }

  resume() {
    this.audioPlayer.unpause();
    this.notifyRequestChannel();
  }

  async skip(toIndex = null) {
    if (toIndex !== null && toIndex > 1) {
      const drop = Math.min(this.queue.length, toIndex - 1);
      this.queue.splice(0, drop);
    }
    this.voteSkipSet.clear();
    liveLyricsController.stop(this.guildId);
    const skipped = this.current;
    if (this.current) {
      this.history.unshift(this.current);
      if (this.history.length > 50) this.history.pop();
    }
    this.isTransitioning = true;
    this.cleanupCurrentStream();
    this.audioPlayer.stop(true);
    this.current = null;
    this.isTransitioning = false;
    await this.playNextTrack();
    return skipped;
  }

  async previous() {
    if (this.history.length === 0) return null;
    const prev = this.history.shift();
    if (this.current) {
      this.queue.unshift(this.current);
    }
    return this.playTrack(prev, 0, { announce: true });
  }

  async seek(targetSec) {
    if (!this.current) throw new Error('Nothing is currently playing.');
    if (this.current.isLive) throw new Error('Cannot seek inside a live radio/stream.');
    const maxSec = this.current.durationSec > 0 ? Math.max(0, this.current.durationSec - 2) : targetSec;
    const clamped = Math.max(0, Math.min(targetSec, maxSec));
    await this.playTrack(this.current, clamped, { announce: false });
    return clamped;
  }

  async setFilter(filterKey) {
    if (!AUDIO_FILTERS[filterKey]) {
      throw new Error(`Unknown filter "${filterKey}".`);
    }
    this.filterKey = filterKey;
    if (this.current) {
      const currentSec = this.current.isLive ? 0 : Math.floor(this.getCurrentPlaybackMs() / 1000);
      await this.playTrack(this.current, currentSec, { announce: false });
    }
    return AUDIO_FILTERS[filterKey];
  }

  setVolume(level) {
    const clamped = Math.min(200, Math.max(0, Math.round(Number(level))));
    this.volume = clamped;
    if (this.activeResource?.volume) {
      this.activeResource.volume.setVolume(computeLogVolume(clamped));
    }
    db.updateGuildSettings(this.guildId, { default_volume: clamped });
    return clamped;
  }

  cycleLoop() {
    const order = ['off', 'track', 'queue'];
    const next = order[(order.indexOf(this.loopMode) + 1) % order.length];
    this.loopMode = next;
    this.notifyRequestChannel();
    return next;
  }

  setLoop(mode) {
    this.loopMode = mode;
    this.notifyRequestChannel();
    return mode;
  }

  shuffleQueue() {
    for (let i = this.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.queue[i], this.queue[j]] = [this.queue[j], this.queue[i]];
    }
    this.notifyRequestChannel();
  }

  set247(enabled, voiceChannelId = null, textChannelId = null, fallbackPlaylistId = undefined) {
    this.mode247 = Boolean(enabled);
    const patch = {
      mode_247: this.mode247 ? 1 : 0,
      voice_channel_id_247: this.mode247 ? voiceChannelId || this.voiceChannelId : null,
      text_channel_id_247: this.mode247 ? textChannelId || this.textChannelId : null,
    };
    if (fallbackPlaylistId !== undefined) {
      patch.fallback_playlist_id = fallbackPlaylistId;
    }
    db.updateGuildSettings(this.guildId, patch);
    if (this.mode247) {
      this.cancelIdleDisconnect();
    }
    this.notifyRequestChannel();
    return this.mode247;
  }

  setAutoplay(enabled) {
    this.autoplay = Boolean(enabled);
    db.updateGuildSettings(this.guildId, { autoplay: this.autoplay ? 1 : 0 });
    this.notifyRequestChannel();
    return this.autoplay;
  }

  setSleepTimer(minutes) {
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
      this.sleepTimerEndsAt = null;
    }
    if (!minutes || minutes <= 0) return null;

    const ms = minutes * 60 * 1000;
    this.sleepTimerEndsAt = Date.now() + ms;
    this.sleepTimer = setTimeout(() => {
      this.sleepTimer = null;
      this.sleepTimerEndsAt = null;
      if (this.mode247) {
        this.stopPlaybackOnly();
      } else {
        this.destroy();
      }
    }, ms);
    return this.sleepTimerEndsAt;
  }

  stopPlaybackOnly() {
    this.isTransitioning = true;
    liveLyricsController.stop(this.guildId);
    this.queue = [];
    this.current = null;
    this.cleanupCurrentStream();
    this.audioPlayer.stop(true);
    this.isTransitioning = false;
    this.notifyRequestChannel();
  }

  destroy() {
    this.stopPlaybackOnly();
    this.cancelIdleDisconnect();
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
    if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      try {
        this.connection.destroy();
      } catch {
        // ignore
      }
    }
    this.connection = null;
    this.voiceChannelId = null;
  }

  async sendNowPlayingAnnouncement() {
    if (!this.textChannelId || !this.current) return;
    const settings = db.getGuildSettings(this.guildId);
    // Avoid duplicating messages inside dedicated #noobify-requests channel
    if (settings.request_channel_id && settings.request_channel_id === this.textChannelId) {
      return;
    }

    const channel = await this.client.channels.fetch(this.textChannelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    // Cleanly disable buttons on previous NP message to reduce clutter
    if (this.nowPlayingMessage) {
      this.nowPlayingMessage.edit({ components: [] }).catch(() => {});
    }

    const payload = await buildNowPlayingPayload(this);
    this.nowPlayingMessage = await channel.send(payload).catch(() => null);
  }

  notifyRequestChannel() {
    if (typeof this.onRequestChannelRefresh === 'function') {
      this.onRequestChannelRefresh(this).catch(() => {});
    }
  }

  toPublicStatus() {
    return {
      guildId: this.guildId,
      voiceChannelId: this.voiceChannelId,
      playing: this.isPlaying(),
      paused: this.isPaused(),
      mode247: this.mode247,
      autoplay: this.autoplay,
      loopMode: this.loopMode,
      filter: this.filterKey,
      volume: this.volume,
      currentMs: this.getCurrentPlaybackMs(),
      current: this.current
        ? {
            title: this.current.title,
            artist: this.current.artist,
            durationSec: this.current.durationSec,
            url: this.current.url,
            thumbnail: this.current.thumbnail,
            source: this.current.source,
            isLive: this.current.isLive,
            requestedBy: this.current.requestedBy?.tag || 'Member',
          }
        : null,
      queueCount: this.queue.length,
      upNext: this.queue.slice(0, 10).map((t) => ({
        title: t.title,
        artist: t.artist,
        durationSec: t.durationSec,
        source: t.source,
      })),
    };
  }
}
