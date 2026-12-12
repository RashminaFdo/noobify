import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = path.resolve(__dirname, '../../data');
const DEFAULT_DB_PATH = path.join(DEFAULT_DATA_DIR, 'noobify.db');

export class NoobifyDatabase {
  constructor(dbPath = process.env.NOOBIFY_DB_PATH || DEFAULT_DB_PATH) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS playlists (
        id TEXT PRIMARY KEY,
        guild_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        owner_tag TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        visibility TEXT NOT NULL CHECK(visibility IN ('public', 'private')) DEFAULT 'public',
        collaborative INTEGER NOT NULL DEFAULT 1,
        source_url TEXT DEFAULT NULL,
        cover_url TEXT DEFAULT NULL,
        play_count INTEGER NOT NULL DEFAULT 0,
        likes_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_playlists_guild_vis
        ON playlists(guild_id, visibility);
      CREATE INDEX IF NOT EXISTS idx_playlists_owner
        ON playlists(guild_id, owner_id);

      CREATE TABLE IF NOT EXISTS playlist_tracks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        title TEXT NOT NULL,
        artist TEXT DEFAULT '',
        duration_sec INTEGER DEFAULT 0,
        url TEXT NOT NULL,
        stream_query TEXT DEFAULT '',
        thumbnail TEXT DEFAULT '',
        source TEXT DEFAULT 'youtube',
        added_by_id TEXT NOT NULL,
        added_by_tag TEXT NOT NULL,
        added_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_playlist_tracks_pid
        ON playlist_tracks(playlist_id, position);

      CREATE TABLE IF NOT EXISTS playlist_likes (
        playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        liked_at TEXT NOT NULL,
        PRIMARY KEY (playlist_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS guild_settings (
        guild_id TEXT PRIMARY KEY,
        mode_247 INTEGER NOT NULL DEFAULT 0,
        voice_channel_id_247 TEXT DEFAULT NULL,
        text_channel_id_247 TEXT DEFAULT NULL,
        fallback_playlist_id TEXT DEFAULT NULL,
        autoplay INTEGER NOT NULL DEFAULT 0,
        default_volume INTEGER NOT NULL DEFAULT 100,
        dj_role_id TEXT DEFAULT NULL,
        vote_skip_enabled INTEGER NOT NULL DEFAULT 0,
        request_channel_id TEXT DEFAULT NULL,
        request_message_id TEXT DEFAULT NULL,
        announce_tracks INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS saved_sessions (
        id TEXT PRIMARY KEY,
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_tag TEXT NOT NULL,
        name TEXT NOT NULL,
        tracks_json TEXT NOT NULL,
        current_index INTEGER NOT NULL DEFAULT 0,
        seek_sec INTEGER NOT NULL DEFAULT 0,
        filter_name TEXT NOT NULL DEFAULT 'off',
        loop_mode TEXT NOT NULL DEFAULT 'off',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS listening_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_tag TEXT NOT NULL,
        track_title TEXT NOT NULL,
        track_artist TEXT DEFAULT '',
        track_url TEXT DEFAULT '',
        track_source TEXT DEFAULT 'youtube',
        duration_sec INTEGER NOT NULL DEFAULT 0,
        played_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_history_guild_user
        ON listening_history(guild_id, user_id);
    `);
  }

  close() {
    this.db.close();
  }

  // =========================================================================
  // ACCESS CONTROL HELPERS (Public vs Private Playlists)
  // =========================================================================

  canViewPlaylist(playlist, userId) {
    if (!playlist) return false;
    return playlist.visibility === 'public' || playlist.owner_id === userId;
  }

  canAddTracksToPlaylist(playlist, userId) {
    if (!playlist) return false;
    if (playlist.owner_id === userId) return true;
    return playlist.visibility === 'public' && Number(playlist.collaborative) === 1;
  }

  canManagePlaylist(playlist, userId) {
    if (!playlist) return false;
    return playlist.owner_id === userId;
  }

  // =========================================================================
  // PLAYLIST CRUD & SEARCH
  // =========================================================================

  createPlaylist({
    guildId,
    ownerId,
    ownerTag,
    name,
    description = '',
    visibility = 'public',
    collaborative = null,
    sourceUrl = null,
    coverUrl = null,
  }) {
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) throw new Error('Playlist name cannot be empty.');
    const vis = visibility === 'private' ? 'private' : 'public';
    const collab = collaborative === null ? (vis === 'public' ? 1 : 0) : collaborative ? 1 : 0;

    // Prevent duplicate names by the same owner in the same guild
    const existing = this.db
      .prepare(
        `SELECT id FROM playlists WHERE guild_id = ? AND owner_id = ? AND lower(name) = lower(?)`
      )
      .get(guildId, ownerId, cleanName);
    if (existing) {
      throw new Error(`You already have a playlist named "${cleanName}".`);
    }

    const now = new Date().toISOString();
    const id = crypto.randomBytes(6).toString('hex');

    this.db
      .prepare(
        `INSERT INTO playlists
         (id, guild_id, owner_id, owner_tag, name, description, visibility, collaborative, source_url, cover_url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        guildId,
        ownerId,
        ownerTag,
        cleanName,
        String(description || '').slice(0, 200),
        vis,
        collab,
        sourceUrl,
        coverUrl,
        now,
        now
      );

    return this.getPlaylistById(id);
  }

  ensureLikedPlaylist(guildId, userId, userTag) {
    const likedName = 'Liked Songs';
    const existing = this.db
      .prepare(
        `SELECT * FROM playlists WHERE guild_id = ? AND owner_id = ? AND lower(name) = lower(?)`
      )
      .get(guildId, userId, likedName);
    if (existing) return existing;

    return this.createPlaylist({
      guildId,
      ownerId: userId,
      ownerTag: userTag,
      name: likedName,
      description: 'Your personal ❤️ Liked Songs vault on Noobify.',
      visibility: 'private',
      collaborative: false,
    });
  }

  getPlaylistById(playlistId) {
    const row = this.db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS track_count
         FROM playlists p WHERE p.id = ?`
      )
      .get(playlistId);
    return row || null;
  }

  /**
   * Resolves a playlist by ID or by name, strictly enforcing Public vs Private visibility.
   * Prefers user's own exact match first, then public exact match, then partial match.
   */
  resolveAccessiblePlaylist(guildId, userId, identifier) {
    const raw = String(identifier || '').trim();
    if (!raw) return null;

    // 1. Direct ID lookup
    const byId = this.getPlaylistById(raw);
    if (byId && byId.guild_id === guildId && this.canViewPlaylist(byId, userId)) {
      return byId;
    }

    // 2. Exact name match owned by user
    const ownExact = this.db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS track_count
         FROM playlists p
         WHERE p.guild_id = ? AND p.owner_id = ? AND lower(p.name) = lower(?)
         LIMIT 1`
      )
      .get(guildId, userId, raw);
    if (ownExact) return ownExact;

    // 3. Exact public name match in guild
    const publicExact = this.db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS track_count
         FROM playlists p
         WHERE p.guild_id = ? AND p.visibility = 'public' AND lower(p.name) = lower(?)
         ORDER BY p.play_count DESC, p.updated_at DESC
         LIMIT 1`
      )
      .get(guildId, raw);
    if (publicExact) return publicExact;

    // 4. Partial accessible match
    const partial = this.db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS track_count
         FROM playlists p
         WHERE p.guild_id = ?
           AND (p.visibility = 'public' OR p.owner_id = ?)
           AND lower(p.name) LIKE lower(?)
         ORDER BY (p.owner_id = ?) DESC, p.play_count DESC
         LIMIT 1`
      )
      .get(guildId, userId, `%${raw}%`, userId);

    return partial || null;
  }

  listPlaylists({ guildId, userId, filter = 'all', memberId = null, sort = 'popular', limit = 50 }) {
    const conditions = ['p.guild_id = ?'];
    const params = [guildId];

    if (memberId) {
      conditions.push('p.owner_id = ?');
      params.push(memberId);
      if (memberId !== userId) {
        // Strict privacy: never expose another member's private playlists
        conditions.push(`p.visibility = 'public'`);
      }
    } else if (filter === 'mine') {
      conditions.push('p.owner_id = ?');
      params.push(userId);
    } else if (filter === 'public') {
      conditions.push(`p.visibility = 'public'`);
    } else if (filter === 'private') {
      conditions.push(`p.visibility = 'private' AND p.owner_id = ?`);
      params.push(userId);
    } else if (filter === 'liked') {
      conditions.push(
        `p.id IN (SELECT playlist_id FROM playlist_likes WHERE user_id = ?) AND (p.visibility = 'public' OR p.owner_id = ?)`
      );
      params.push(userId, userId);
    } else {
      // 'all' = all public + user's own private
      conditions.push(`(p.visibility = 'public' OR p.owner_id = ?)`);
      params.push(userId);
    }

    let orderBy = 'p.play_count DESC, p.likes_count DESC, p.updated_at DESC';
    if (sort === 'recent') orderBy = 'p.updated_at DESC';
    if (sort === 'name') orderBy = 'lower(p.name) ASC';

    params.push(limit);

    return this.db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS track_count
         FROM playlists p
         WHERE ${conditions.join(' AND ')}
         ORDER BY ${orderBy}
         LIMIT ?`
      )
      .all(...params);
  }

  /**
   * Used by slash command autocomplete & Save-to-Playlist dropdown.
   * mode: 'view' | 'add' | 'manage'
   */
  searchAccessiblePlaylists(guildId, userId, query = '', mode = 'view', limit = 25) {
    const q = `%${String(query || '').trim()}%`;
    let accessClause = `(p.visibility = 'public' OR p.owner_id = ?)`;
    let params = [guildId, userId, q, userId, limit];

    if (mode === 'manage') {
      accessClause = `p.owner_id = ?`;
      params = [guildId, userId, q, userId, limit];
    } else if (mode === 'add') {
      accessClause = `(p.owner_id = ? OR (p.visibility = 'public' AND p.collaborative = 1))`;
      params = [guildId, userId, q, userId, limit];
    }

    return this.db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS track_count
         FROM playlists p
         WHERE p.guild_id = ?
           AND ${accessClause}
           AND lower(p.name) LIKE lower(?)
         ORDER BY (p.owner_id = ?) DESC, p.play_count DESC, p.updated_at DESC
         LIMIT ?`
      )
      .all(...params);
  }

  getPlaylistTracks(playlistId) {
    return this.db
      .prepare(
        `SELECT * FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC, id ASC`
      )
      .all(playlistId);
  }

  addTracksToPlaylist(playlistId, tracks, addedById, addedByTag) {
    const playlist = this.getPlaylistById(playlistId);
    if (!playlist) throw new Error('Playlist not found.');
    if (!this.canAddTracksToPlaylist(playlist, addedById)) {
      throw new Error('You do not have permission to add songs to this playlist.');
    }

    const maxPosRow = this.db
      .prepare(`SELECT COALESCE(MAX(position), 0) AS max_pos FROM playlist_tracks WHERE playlist_id = ?`)
      .get(playlistId);
    let pos = Number(maxPosRow?.max_pos || 0);
    const now = new Date().toISOString();

    const insertStmt = this.db.prepare(`
      INSERT INTO playlist_tracks
      (playlist_id, position, title, artist, duration_sec, url, stream_query, thumbnail, source, added_by_id, added_by_tag, added_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let firstThumb = playlist.cover_url;
    this.db.exec('BEGIN');
    try {
      for (const track of tracks) {
        pos += 1;
        if (!firstThumb && track.thumbnail) firstThumb = track.thumbnail;
        insertStmt.run(
          playlistId,
          pos,
          String(track.title || 'Unknown Track').slice(0, 200),
          String(track.artist || '').slice(0, 120),
          Math.max(0, Math.floor(Number(track.durationSec || 0))),
          String(track.url || ''),
          String(track.streamQuery || ''),
          String(track.thumbnail || ''),
          String(track.source || 'youtube'),
          addedById,
          addedByTag,
          now
        );
      }
      this.db
        .prepare(`UPDATE playlists SET updated_at = ?, cover_url = COALESCE(cover_url, ?) WHERE id = ?`)
        .run(now, firstThumb || null, playlistId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return this.getPlaylistById(playlistId);
  }

  removeTrackFromPlaylist(playlistId, userId, oneBasedPosition) {
    const playlist = this.getPlaylistById(playlistId);
    if (!playlist) throw new Error('Playlist not found.');
    if (!this.canManagePlaylist(playlist, userId)) {
      throw new Error('Only the playlist owner can remove songs from this playlist.');
    }

    const tracks = this.getPlaylistTracks(playlistId);
    const idx = oneBasedPosition - 1;
    if (idx < 0 || idx >= tracks.length) {
      throw new Error(`Track #${oneBasedPosition} does not exist (playlist has ${tracks.length} tracks).`);
    }

    const target = tracks[idx];
    this.db.prepare(`DELETE FROM playlist_tracks WHERE id = ?`).run(target.id);

    // Re-number remaining tracks cleanly
    const remaining = this.getPlaylistTracks(playlistId);
    const updateStmt = this.db.prepare(`UPDATE playlist_tracks SET position = ? WHERE id = ?`);
    this.db.exec('BEGIN');
    try {
      remaining.forEach((t, i) => updateStmt.run(i + 1, t.id));
      this.db
        .prepare(`UPDATE playlists SET updated_at = ? WHERE id = ?`)
        .run(new Date().toISOString(), playlistId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return target;
  }

  renamePlaylist(playlistId, userId, newName) {
    const playlist = this.getPlaylistById(playlistId);
    if (!playlist) throw new Error('Playlist not found.');
    if (!this.canManagePlaylist(playlist, userId)) {
      throw new Error('Only the playlist owner can rename this playlist.');
    }
    const clean = String(newName || '').trim().slice(0, 80);
    if (!clean) throw new Error('New playlist name cannot be empty.');

    const dup = this.db
      .prepare(
        `SELECT id FROM playlists WHERE guild_id = ? AND owner_id = ? AND lower(name) = lower(?) AND id != ?`
      )
      .get(playlist.guild_id, userId, clean, playlistId);
    if (dup) throw new Error(`You already have a playlist named "${clean}".`);

    this.db
      .prepare(`UPDATE playlists SET name = ?, updated_at = ? WHERE id = ?`)
      .run(clean, new Date().toISOString(), playlistId);
    return this.getPlaylistById(playlistId);
  }

  updatePlaylistVisibility(playlistId, userId, visibility, collaborative = null) {
    const playlist = this.getPlaylistById(playlistId);
    if (!playlist) throw new Error('Playlist not found.');
    if (!this.canManagePlaylist(playlist, userId)) {
      throw new Error('Only the playlist owner can change visibility.');
    }
    const vis = visibility === 'private' ? 'private' : 'public';
    const collab =
      vis === 'private'
        ? 0
        : collaborative === null
          ? Number(playlist.collaborative)
          : collaborative
            ? 1
            : 0;

    this.db
      .prepare(`UPDATE playlists SET visibility = ?, collaborative = ?, updated_at = ? WHERE id = ?`)
      .run(vis, collab, new Date().toISOString(), playlistId);
    return this.getPlaylistById(playlistId);
  }

  deletePlaylist(playlistId, userId) {
    const playlist = this.getPlaylistById(playlistId);
    if (!playlist) throw new Error('Playlist not found.');
    if (!this.canManagePlaylist(playlist, userId)) {
      throw new Error('Only the playlist owner can delete this playlist.');
    }
    this.db.prepare(`DELETE FROM playlists WHERE id = ?`).run(playlistId);
    return playlist;
  }

  clonePlaylist(sourcePlaylistId, guildId, newOwnerId, newOwnerTag, newName, visibility = 'private') {
    const source = this.getPlaylistById(sourcePlaylistId);
    if (!source || source.guild_id !== guildId || !this.canViewPlaylist(source, newOwnerId)) {
      throw new Error('Source playlist not found or is private.');
    }

    const created = this.createPlaylist({
      guildId,
      ownerId: newOwnerId,
      ownerTag: newOwnerTag,
      name: newName,
      description: `Cloned from "${source.name}" by ${source.owner_tag}`,
      visibility,
      sourceUrl: source.source_url,
      coverUrl: source.cover_url,
    });

    const tracks = this.getPlaylistTracks(source.id).map((t) => ({
      title: t.title,
      artist: t.artist,
      durationSec: t.duration_sec,
      url: t.url,
      streamQuery: t.stream_query,
      thumbnail: t.thumbnail,
      source: t.source,
    }));

    if (tracks.length > 0) {
      this.addTracksToPlaylist(created.id, tracks, newOwnerId, newOwnerTag);
    }

    return this.getPlaylistById(created.id);
  }

  incrementPlaylistPlayCount(playlistId) {
    this.db.prepare(`UPDATE playlists SET play_count = play_count + 1 WHERE id = ?`).run(playlistId);
  }

  togglePlaylistLike(playlistId, userId) {
    const playlist = this.getPlaylistById(playlistId);
    if (!playlist || !this.canViewPlaylist(playlist, userId)) {
      throw new Error('Playlist not found or is private.');
    }

    const exists = this.db
      .prepare(`SELECT 1 FROM playlist_likes WHERE playlist_id = ? AND user_id = ?`)
      .get(playlistId, userId);

    if (exists) {
      this.db
        .prepare(`DELETE FROM playlist_likes WHERE playlist_id = ? AND user_id = ?`)
        .run(playlistId, userId);
      this.db
        .prepare(`UPDATE playlists SET likes_count = MAX(0, likes_count - 1) WHERE id = ?`)
        .run(playlistId);
      return { liked: false, likesCount: Math.max(0, Number(playlist.likes_count) - 1) };
    }

    this.db
      .prepare(`INSERT INTO playlist_likes (playlist_id, user_id, liked_at) VALUES (?, ?, ?)`)
      .run(playlistId, userId, new Date().toISOString());
    this.db
      .prepare(`UPDATE playlists SET likes_count = likes_count + 1 WHERE id = ?`)
      .run(playlistId);
    return { liked: true, likesCount: Number(playlist.likes_count) + 1 };
  }

  /**
   * Strictly returns ONLY public playlists (used by the Web API).
   */
  getPublicPlaylistsForWeb(guildId = null, limit = 50) {
    if (guildId) {
      return this.db
        .prepare(
          `SELECT p.id, p.guild_id, p.owner_tag, p.name, p.description, p.visibility, p.collaborative,
                  p.cover_url, p.play_count, p.likes_count, p.created_at, p.updated_at,
                  (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS track_count
           FROM playlists p
           WHERE p.guild_id = ? AND p.visibility = 'public'
           ORDER BY p.play_count DESC, p.likes_count DESC, p.updated_at DESC
           LIMIT ?`
        )
        .all(guildId, limit);
    }
    return this.db
      .prepare(
        `SELECT p.id, p.guild_id, p.owner_tag, p.name, p.description, p.visibility, p.collaborative,
                p.cover_url, p.play_count, p.likes_count, p.created_at, p.updated_at,
                (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS track_count
         FROM playlists p
         WHERE p.visibility = 'public'
         ORDER BY p.play_count DESC, p.likes_count DESC, p.updated_at DESC
         LIMIT ?`
      )
      .all(limit);
  }

  // =========================================================================
  // GUILD SETTINGS & 24/7 MODE
  // =========================================================================

  getGuildSettings(guildId) {
    const existing = this.db
      .prepare(`SELECT * FROM guild_settings WHERE guild_id = ?`)
      .get(guildId);
    if (existing) return existing;

    const now = new Date().toISOString();
    this.db
      .prepare(`INSERT INTO guild_settings (guild_id, updated_at) VALUES (?, ?)`)
      .run(guildId, now);
    return this.db.prepare(`SELECT * FROM guild_settings WHERE guild_id = ?`).get(guildId);
  }

  updateGuildSettings(guildId, patch) {
    this.getGuildSettings(guildId);
    const allowed = [
      'mode_247',
      'voice_channel_id_247',
      'text_channel_id_247',
      'fallback_playlist_id',
      'autoplay',
      'default_volume',
      'dj_role_id',
      'vote_skip_enabled',
      'request_channel_id',
      'request_message_id',
      'announce_tracks',
    ];
    const sets = [];
    const values = [];
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) {
        sets.push(`${key} = ?`);
        values.push(patch[key]);
      }
    }
    if (sets.length === 0) return this.getGuildSettings(guildId);

    sets.push('updated_at = ?');
    values.push(new Date().toISOString(), guildId);

    this.db
      .prepare(`UPDATE guild_settings SET ${sets.join(', ')} WHERE guild_id = ?`)
      .run(...values);
    return this.getGuildSettings(guildId);
  }

  getAll247Guilds() {
    return this.db
      .prepare(
        `SELECT * FROM guild_settings WHERE mode_247 = 1 AND voice_channel_id_247 IS NOT NULL`
      )
      .all();
  }

  // =========================================================================
  // SAVED SESSIONS (Queue Bookmarks)
  // =========================================================================

  saveSession({ guildId, userId, userTag, name, tracks, currentIndex = 0, seekSec = 0, filterName = 'off', loopMode = 'off' }) {
    const clean = String(name || '').trim().slice(0, 60);
    if (!clean) throw new Error('Session name cannot be empty.');
    const id = crypto.randomBytes(5).toString('hex');
    const now = new Date().toISOString();

    // Upsert by (guild_id, user_id, lower(name))
    const existing = this.db
      .prepare(`SELECT id FROM saved_sessions WHERE guild_id = ? AND user_id = ? AND lower(name) = lower(?)`)
      .get(guildId, userId, clean);
    if (existing) {
      this.db
        .prepare(
          `UPDATE saved_sessions
           SET tracks_json = ?, current_index = ?, seek_sec = ?, filter_name = ?, loop_mode = ?, created_at = ?
           WHERE id = ?`
        )
        .run(JSON.stringify(tracks), currentIndex, seekSec, filterName, loopMode, now, existing.id);
      return this.db.prepare(`SELECT * FROM saved_sessions WHERE id = ?`).get(existing.id);
    }

    this.db
      .prepare(
        `INSERT INTO saved_sessions
         (id, guild_id, user_id, user_tag, name, tracks_json, current_index, seek_sec, filter_name, loop_mode, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, guildId, userId, userTag, clean, JSON.stringify(tracks), currentIndex, seekSec, filterName, loopMode, now);

    return this.db.prepare(`SELECT * FROM saved_sessions WHERE id = ?`).get(id);
  }

  listSessions(guildId, userId) {
    return this.db
      .prepare(
        `SELECT * FROM saved_sessions WHERE guild_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 20`
      )
      .all(guildId, userId);
  }

  getSessionByName(guildId, userId, name) {
    return (
      this.db
        .prepare(
          `SELECT * FROM saved_sessions WHERE guild_id = ? AND user_id = ? AND (id = ? OR lower(name) = lower(?)) LIMIT 1`
        )
        .get(guildId, userId, name, name) || null
    );
  }

  deleteSession(guildId, userId, name) {
    const s = this.getSessionByName(guildId, userId, name);
    if (!s) return null;
    this.db.prepare(`DELETE FROM saved_sessions WHERE id = ?`).run(s.id);
    return s;
  }

  // =========================================================================
  // LISTENING HISTORY & WRAPPED STATS
  // =========================================================================

  recordListening({ guildId, userId, userTag, trackTitle, trackArtist, trackUrl, trackSource, durationSec }) {
    if (!guildId || !userId || !trackTitle) return;
    this.db
      .prepare(
        `INSERT INTO listening_history
         (guild_id, user_id, user_tag, track_title, track_artist, track_url, track_source, duration_sec, played_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        guildId,
        userId,
        userTag || 'Member',
        String(trackTitle).slice(0, 200),
        String(trackArtist || '').slice(0, 120),
        String(trackUrl || ''),
        String(trackSource || 'youtube'),
        Math.max(0, Math.floor(Number(durationSec || 0))),
        new Date().toISOString()
      );
  }

  getUserMusicStats(guildId, userId) {
    const summary = this.db
      .prepare(
        `SELECT COUNT(*) AS total_tracks, COALESCE(SUM(duration_sec), 0) AS total_sec
         FROM listening_history WHERE guild_id = ? AND user_id = ?`
      )
      .get(guildId, userId);

    const topTracks = this.db
      .prepare(
        `SELECT track_title AS title, track_artist AS artist, COUNT(*) AS plays
         FROM listening_history
         WHERE guild_id = ? AND user_id = ?
         GROUP BY lower(track_title)
         ORDER BY plays DESC, MAX(played_at) DESC
         LIMIT 5`
      )
      .all(guildId, userId);

    const topArtists = this.db
      .prepare(
        `SELECT track_artist AS artist, COUNT(*) AS plays
         FROM listening_history
         WHERE guild_id = ? AND user_id = ? AND track_artist != ''
         GROUP BY lower(track_artist)
         ORDER BY plays DESC
         LIMIT 5`
      )
      .all(guildId, userId);

    const playlistStats = this.db
      .prepare(
        `SELECT COUNT(*) AS total_playlists,
                SUM(CASE WHEN visibility = 'public' THEN 1 ELSE 0 END) AS public_playlists,
                COALESCE(SUM(play_count), 0) AS total_playlist_plays
         FROM playlists WHERE guild_id = ? AND owner_id = ?`
      )
      .get(guildId, userId);

    return {
      totalTracks: Number(summary?.total_tracks || 0),
      totalMinutes: Math.round(Number(summary?.total_sec || 0) / 60),
      topTracks,
      topArtists,
      totalPlaylists: Number(playlistStats?.total_playlists || 0),
      publicPlaylists: Number(playlistStats?.public_playlists || 0),
      totalPlaylistPlays: Number(playlistStats?.total_playlist_plays || 0),
    };
  }

  getGuildLeaderboard(guildId = null, limit = 10) {
    const where = guildId ? 'WHERE guild_id = ?' : '';
    const params = guildId ? [guildId, limit] : [limit];

    const topListeners = this.db
      .prepare(
        `SELECT user_id, MAX(user_tag) AS user_tag, COUNT(*) AS tracks_played,
                ROUND(COALESCE(SUM(duration_sec), 0) / 60.0) AS minutes
         FROM listening_history
         ${where}
         GROUP BY user_id
         ORDER BY minutes DESC, tracks_played DESC
         LIMIT ?`
      )
      .all(...params);

    const topTracks = this.db
      .prepare(
        `SELECT track_title AS title, track_artist AS artist, track_source AS source, COUNT(*) AS plays
         FROM listening_history
         ${where}
         GROUP BY lower(track_title)
         ORDER BY plays DESC
         LIMIT ?`
      )
      .all(...params);

    return { topListeners, topTracks };
  }
}

export const db = new NoobifyDatabase();
