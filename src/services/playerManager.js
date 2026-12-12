import { GuildPlayer } from './guildPlayer.js';
import { db } from './database.js';
import { refreshRequestChannelBanner } from './requestChannel.js';

class PlayerManager {
  constructor() {
    this.players = new Map(); // guildId -> GuildPlayer
    this.client = null;
  }

  init(client) {
    this.client = client;
  }

  get(guildId) {
    return this.players.get(guildId) || null;
  }

  getOrCreate(guildId) {
    let player = this.players.get(guildId);
    if (!player) {
      player = new GuildPlayer(guildId, this.client);
      player.onRequestChannelRefresh = async (p) => {
        if (this.client) {
          await refreshRequestChannelBanner(this.client, p);
        }
      };
      this.players.set(guildId, player);
    }
    return player;
  }

  destroy(guildId) {
    const player = this.players.get(guildId);
    if (player) {
      player.destroy();
      this.players.delete(guildId);
    }
  }

  destroyAll() {
    for (const [guildId, player] of this.players.entries()) {
      try {
        player.destroy();
      } catch {
        // ignore
      }
      this.players.delete(guildId);
    }
  }

  /**
   * Automatically rejoins all guilds with 24/7 mode enabled when Noobify boots up!
   */
  async restore247Sessions(client) {
    this.client = client;
    const guilds = db.getAll247Guilds();
    for (const row of guilds) {
      try {
        const guild = await client.guilds.fetch(row.guild_id).catch(() => null);
        if (!guild) continue;
        const vc = await guild.channels.fetch(row.voice_channel_id_247).catch(() => null);
        if (!vc || !vc.isVoiceBased()) continue;

        const player = this.getOrCreate(row.guild_id);
        await player.connect(vc, row.text_channel_id_247);
        console.log(`[24/7] Restored persistent voice session in ${guild.name} -> #${vc.name}`);

        if (row.fallback_playlist_id) {
          const tracks = db.getPlaylistTracks(row.fallback_playlist_id);
          if (tracks.length > 0) {
            await player.enqueue(
              tracks.map((t) => ({
                title: t.title,
                artist: t.artist,
                durationSec: t.duration_sec,
                url: t.url,
                streamQuery: t.stream_query,
                thumbnail: t.thumbnail,
                source: t.source,
                requestedBy: { id: '247', tag: '24/7 Auto-Resume' },
              })),
              { shuffle: true }
            );
          }
        }
      } catch (err) {
        console.error(`[24/7] Could not restore guild ${row.guild_id}:`, err.message);
      }
    }
  }

  getAllStatuses() {
    const list = [];
    for (const player of this.players.values()) {
      if (player.current || player.connection || player.mode247) {
        list.push(player.toPublicStatus());
      }
    }
    return list;
  }
}

export const playerManager = new PlayerManager();
