import yts from 'yt-search';
import spotifyUrlInfo from 'spotify-url-info';
import { runYtDlpJson } from './binaries.js';
import { RADIO_MAP, RADIO_STATIONS } from '../config/constants.js';

const spotify = spotifyUrlInfo(fetch);

const DIRECT_AUDIO_EXT_RE = /\.(mp3|flac|wav|ogg|m4a|aac|opus|webm|m3u8|pls)(\?.*)?$/i;
const URL_RE = /^https?:\/\//i;

function isUrl(str) {
  return URL_RE.test(String(str || '').trim());
}

function normalizeTrack(raw, requestedBy = null) {
  return {
    title: String(raw.title || 'Unknown Track').trim(),
    artist: String(raw.artist || raw.author || '').trim(),
    durationSec: Math.max(0, Math.floor(Number(raw.durationSec || 0))),
    url: String(raw.url || '').trim(),
    resolvedUrl: raw.resolvedUrl || (raw.source === 'youtube' || raw.isDirect ? raw.url : null),
    streamQuery: String(raw.streamQuery || '').trim(),
    thumbnail: String(raw.thumbnail || '').trim(),
    source: raw.source || 'youtube',
    isLive: Boolean(raw.isLive),
    isDirect: Boolean(raw.isDirect),
    requestedBy: requestedBy || raw.requestedBy || null,
  };
}

/**
 * Fast YouTube search via yt-search (used for /play autocomplete, /search, and Spotify/Apple lazy matching).
 */
export async function searchTracks(query, limit = 8) {
  const clean = String(query || '').trim();
  if (!clean) return [];

  try {
    const res = await yts(clean);
    const videos = (res?.videos || []).slice(0, limit);
    if (videos.length > 0) {
      return videos.map((v) =>
        normalizeTrack({
          title: v.title,
          artist: v.author?.name || '',
          durationSec: v.seconds || 0,
          url: v.url,
          resolvedUrl: v.url,
          thumbnail: v.thumbnail || v.image || '',
          source: 'youtube',
          isLive: Boolean(v.seconds === 0),
        })
      );
    }
  } catch {
    // Fallback to yt-dlp ytsearch below
  }

  try {
    const data = await runYtDlpJson([
      '--flat-playlist',
      '--dump-single-json',
      `ytsearch${Math.min(limit, 5)}:${clean}`,
    ]);
    const entries = Array.isArray(data?.entries) ? data.entries : data ? [data] : [];
    return entries
      .filter((e) => e && (e.url || e.webpage_url || e.id))
      .map((e) => {
        const videoUrl = e.webpage_url || (e.id ? `https://www.youtube.com/watch?v=${e.id}` : e.url);
        return normalizeTrack({
          title: e.title || 'Unknown Track',
          artist: e.uploader || e.channel || '',
          durationSec: Number(e.duration || 0),
          url: videoUrl,
          resolvedUrl: videoUrl,
          thumbnail: e.thumbnail || (e.id ? `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg` : ''),
          source: 'youtube',
          isLive: Boolean(e.is_live),
        });
      });
  } catch {
    return [];
  }
}

/**
 * Resolves a lazy track (e.g., Spotify / Apple Music / Deezer metadata track) into a playable YouTube URL.
 */
export async function resolvePlayableUrl(track) {
  if (track.isDirect) return track.url;
  if (track.resolvedUrl && isUrl(track.resolvedUrl)) return track.resolvedUrl;
  if (track.source === 'youtube' && isUrl(track.url)) {
    track.resolvedUrl = track.url;
    return track.url;
  }

  const query =
    track.streamQuery ||
    `${track.artist ? `${track.artist} - ` : ''}${track.title} official audio`;

  const candidates = await searchTracks(query, 5);
  if (candidates.length === 0) {
    throw new Error(`Could not find a playable audio stream for "${track.title}".`);
  }

  // Pick closest duration match if track.durationSec is known (avoids 1-hour loops or 15s shorts)
  let best = candidates[0];
  if (track.durationSec > 15) {
    let bestDiff = Infinity;
    for (const c of candidates) {
      if (!c.durationSec) continue;
      const diff = Math.abs(c.durationSec - track.durationSec);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = c;
      }
    }
  }

  track.resolvedUrl = best.url;
  if (!track.thumbnail && best.thumbnail) track.thumbnail = best.thumbnail;
  if (!track.durationSec && best.durationSec) track.durationSec = best.durationSec;
  return best.url;
}

// ============================================================================
// SPOTIFY RESOLVER (100% Free, Zero API Key Required!)
// ============================================================================

async function expandShortUrl(url) {
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Noobify/1.0)' },
    });
    return res.url || url;
  } catch {
    return url;
  }
}

async function resolveSpotifyFallbackEmbed(url) {
  // Parse https://open.spotify.com/{type}/{id}
  const match = url.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album|playlist|artist)\/([a-zA-Z0-9]+)/i);
  if (!match) return null;
  const [, type, id] = match;

  // Try Spotify Embed page __NEXT_DATA__ JSON
  const embedRes = await fetch(`https://open.spotify.com/embed/${type}/${id}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
  });
  if (embedRes.ok) {
    const html = await embedRes.text();
    const nextDataMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    if (nextDataMatch) {
      const json = JSON.parse(nextDataMatch[1]);
      const entity = json?.props?.pageProps?.state?.data?.entity;
      if (entity) {
        const cover =
          entity.coverArt?.sources?.[0]?.url ||
          entity.visualIdentity?.image?.[0]?.url ||
          '';
        if (type === 'track') {
          const artist = (entity.artists || []).map((a) => a.name).join(', ');
          return {
            isPlaylist: false,
            playlistName: null,
            tracks: [
              normalizeTrack({
                title: entity.name || entity.title,
                artist,
                durationSec: Math.round(Number(entity.duration || 0) / 1000),
                url,
                streamQuery: `${artist} - ${entity.name || entity.title} official audio`,
                thumbnail: cover,
                source: 'spotify',
              }),
            ],
          };
        }
        const trackList = entity.trackList || [];
        if (trackList.length > 0) {
          return {
            isPlaylist: true,
            playlistName: entity.name || entity.title || 'Spotify Playlist',
            coverUrl: cover,
            tracks: trackList.map((t) => {
              const artist = t.subtitle || '';
              return normalizeTrack({
                title: t.title || 'Unknown Track',
                artist,
                durationSec: Math.round(Number(t.duration || 0) / 1000),
                url: t.uri ? `https://open.spotify.com/track/${t.uri.split(':').pop()}` : url,
                streamQuery: `${artist} - ${t.title} official audio`,
                thumbnail: cover,
                source: 'spotify',
              });
            }),
          };
        }
      }
    }
  }

  // Fallback to Spotify oEmbed for single tracks
  const oembedRes = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`);
  if (oembedRes.ok) {
    const oembed = await oembedRes.json();
    return {
      isPlaylist: false,
      playlistName: null,
      tracks: [
        normalizeTrack({
          title: oembed.title || 'Spotify Track',
          artist: '',
          durationSec: 0,
          url,
          streamQuery: `${oembed.title} official audio`,
          thumbnail: oembed.thumbnail_url || '',
          source: 'spotify',
        }),
      ],
    };
  }

  return null;
}

async function resolveSpotifyUrl(rawUrl, requestedBy) {
  let url = rawUrl.trim();
  if (/spotify\.link|spoti\.fi/i.test(url)) {
    url = await expandShortUrl(url);
  }
  if (url.startsWith('spotify:')) {
    const [, type, id] = url.split(':');
    if (type && id) url = `https://open.spotify.com/${type}/${id}`;
  }

  // Primary: spotify-url-info (zero API key)
  try {
    const data = await spotify.getData(url);
    const type = data?.type;
    const cover =
      data?.coverArt?.sources?.[0]?.url ||
      data?.images?.[0]?.url ||
      data?.visualIdentity?.image?.[0]?.url ||
      '';

    if (type === 'track') {
      const artist = (data.artists || []).map((a) => a.name).join(', ');
      return {
        isPlaylist: false,
        playlistName: null,
        source: 'spotify',
        coverUrl: cover,
        tracks: [
          normalizeTrack(
            {
              title: data.name || data.title,
              artist,
              durationSec: Math.round(Number(data.duration || data.duration_ms || 0) / 1000),
              url,
              streamQuery: `${artist} - ${data.name || data.title} official audio`,
              thumbnail: cover,
              source: 'spotify',
            },
            requestedBy
          ),
        ],
      };
    }

    const rawTracks = await spotify.getTracks(url);
    if (Array.isArray(rawTracks) && rawTracks.length > 0) {
      return {
        isPlaylist: true,
        playlistName: data?.name || data?.title || 'Spotify Playlist',
        source: 'spotify',
        coverUrl: cover,
        tracks: rawTracks.map((t) => {
          const artist =
            t.artist ||
            (Array.isArray(t.artists) ? t.artists.map((a) => a.name).join(', ') : '');
          const trackId = t.uri?.split(':').pop() || t.id || '';
          return normalizeTrack(
            {
              title: t.name || t.title || 'Unknown Track',
              artist,
              durationSec: Math.round(Number(t.duration || t.duration_ms || 0) / 1000),
              url: trackId ? `https://open.spotify.com/track/${trackId}` : url,
              streamQuery: `${artist} - ${t.name || t.title} official audio`,
              thumbnail: t.coverArt?.sources?.[0]?.url || cover,
              source: 'spotify',
            },
            requestedBy
          );
        }),
      };
    }
  } catch {
    // Fall through to custom embed parser
  }

  const fallback = await resolveSpotifyFallbackEmbed(url);
  if (fallback && fallback.tracks.length > 0) {
    fallback.tracks = fallback.tracks.map((t) => ({ ...t, requestedBy }));
    return { ...fallback, source: 'spotify' };
  }

  throw new Error('Could not read that Spotify link. Make sure the playlist or track is public.');
}

// ============================================================================
// DEEZER RESOLVER (Free Public API, Zero Auth!)
// ============================================================================

async function resolveDeezerUrl(rawUrl, requestedBy) {
  let url = rawUrl.trim();
  if (/deezer\.page\.link/i.test(url)) {
    url = await expandShortUrl(url);
  }
  const match = url.match(/deezer\.com\/(?:[a-z]{2}\/)?(track|album|playlist)\/(\d+)/i);
  if (!match) throw new Error('Unsupported Deezer URL format.');
  const [, type, id] = match;

  const res = await fetch(`https://api.deezer.com/${type}/${id}`);
  if (!res.ok) throw new Error(`Deezer API error (${res.status}).`);
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || 'Deezer item not found.');

  if (type === 'track') {
    const artist = data.artist?.name || '';
    return {
      isPlaylist: false,
      playlistName: null,
      source: 'deezer',
      coverUrl: data.album?.cover_big || data.album?.cover_medium || '',
      tracks: [
        normalizeTrack(
          {
            title: data.title,
            artist,
            durationSec: Number(data.duration || 0),
            url: data.link || url,
            streamQuery: `${artist} - ${data.title} official audio`,
            thumbnail: data.album?.cover_big || '',
            source: 'deezer',
          },
          requestedBy
        ),
      ],
    };
  }

  const items = data.tracks?.data || [];
  const cover = data.picture_big || data.cover_big || '';
  return {
    isPlaylist: true,
    playlistName: data.title || 'Deezer Playlist',
    source: 'deezer',
    coverUrl: cover,
    tracks: items.map((t) => {
      const artist = t.artist?.name || '';
      return normalizeTrack(
        {
          title: t.title,
          artist,
          durationSec: Number(t.duration || 0),
          url: t.link || url,
          streamQuery: `${artist} - ${t.title} official audio`,
          thumbnail: t.album?.cover_big || cover,
          source: 'deezer',
        },
        requestedBy
      );
    }),
  };
}

// ============================================================================
// APPLE MUSIC RESOLVER (Free iTunes Lookup + Public Page Metadata)
// ============================================================================

async function resolveAppleMusicUrl(rawUrl, requestedBy) {
  const url = new URL(rawUrl);
  const trackParam = url.searchParams.get('i');
  const numericIdMatch = rawUrl.match(/\/(\d+)(?:\?|$)/);
  const lookupId = trackParam || numericIdMatch?.[1];

  if (lookupId) {
    const res = await fetch(`https://itunes.apple.com/lookup?id=${lookupId}&entity=song`);
    if (res.ok) {
      const json = await res.json();
      const songs = (json.results || []).filter((r) => r.wrapperType === 'track');
      if (songs.length > 0) {
        const collection = (json.results || []).find((r) => r.wrapperType === 'collection');
        return {
          isPlaylist: songs.length > 1,
          playlistName: collection?.collectionName || null,
          source: 'apple',
          coverUrl: (songs[0].artworkUrl100 || '').replace('100x100', '600x600'),
          tracks: songs.map((s) =>
            normalizeTrack(
              {
                title: s.trackName,
                artist: s.artistName || '',
                durationSec: Math.round(Number(s.trackTimeMillis || 0) / 1000),
                url: s.trackViewUrl || rawUrl,
                streamQuery: `${s.artistName || ''} - ${s.trackName} official audio`,
                thumbnail: (s.artworkUrl100 || '').replace('100x100', '600x600'),
                source: 'apple',
              },
              requestedBy
            )
          ),
        };
      }
    }
  }

  // Fallback for Apple Music playlists via public HTML og:title / JSON-LD
  const htmlRes = await fetch(rawUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Noobify/1.0)' },
  });
  if (htmlRes.ok) {
    const html = await htmlRes.text();
    const ldMatches = [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)];
    for (const m of ldMatches) {
      try {
        const parsed = JSON.parse(m[1]);
        const list = parsed?.track || parsed?.tracks || [];
        if (Array.isArray(list) && list.length > 0) {
          return {
            isPlaylist: true,
            playlistName: parsed.name || 'Apple Music Playlist',
            source: 'apple',
            coverUrl: parsed.image || '',
            tracks: list.slice(0, 100).map((t) => {
              const artist = t.byArtist?.name || '';
              return normalizeTrack(
                {
                  title: t.name || 'Unknown Track',
                  artist,
                  durationSec: 0,
                  url: t.url || rawUrl,
                  streamQuery: `${artist} - ${t.name} official audio`,
                  thumbnail: parsed.image || '',
                  source: 'apple',
                },
                requestedBy
              );
            }),
          };
        }
      } catch {
        // continue
      }
    }
  }

  throw new Error('Could not read that Apple Music link. Try a public track, album, or playlist URL.');
}

// ============================================================================
// YOUTUBE / YOUTUBE MIX / SOUNDCLOUD / BANDCAMP / 1800+ SITES RESOLVER
// ============================================================================

function detectSourceFromUrl(url) {
  const lower = url.toLowerCase();
  if (lower.includes('youtube.com') || lower.includes('youtu.be')) return 'youtube';
  if (lower.includes('soundcloud.com')) return 'soundcloud';
  if (lower.includes('spotify.com') || lower.includes('spotify.link') || lower.includes('spoti.fi')) return 'spotify';
  if (lower.includes('music.apple.com')) return 'apple';
  if (lower.includes('deezer.com') || lower.includes('deezer.page.link')) return 'deezer';
  return 'other';
}

function extractYouTubeVideoId(url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.includes('youtu.be')) {
      return parsed.pathname.replace(/^\//, '').split('/')[0] || null;
    }
    if (parsed.searchParams.get('v')) {
      return parsed.searchParams.get('v');
    }
    const shorts = parsed.pathname.match(/\/(?:shorts|live|embed)\/([a-zA-Z0-9_-]{11})/);
    return shorts ? shorts[1] : null;
  } catch {
    return null;
  }
}

async function resolveYouTubeOrYtDlpUrl(rawUrl, requestedBy, options = {}) {
  const source = detectSourceFromUrl(rawUrl);
  const parsedUrl = new URL(rawUrl);
  const hasListParam = parsedUrl.searchParams.has('list') || parsedUrl.pathname.includes('/playlist');
  const maxPlaylistItems = options.maxPlaylistItems || 60;

  // Fast path: Single YouTube video (no playlist/mix param, or preferSingle=true)
  if (source === 'youtube' && (!hasListParam || options.preferSingle)) {
    const videoId = extractYouTubeVideoId(rawUrl);
    if (videoId) {
      try {
        const info = await yts({ videoId });
        if (info && info.title) {
          return {
            isPlaylist: false,
            playlistName: null,
            source: 'youtube',
            coverUrl: info.thumbnail || info.image || '',
            tracks: [
              normalizeTrack(
                {
                  title: info.title,
                  artist: info.author?.name || '',
                  durationSec: info.seconds || 0,
                  url: info.url || `https://www.youtube.com/watch?v=${videoId}`,
                  resolvedUrl: info.url || `https://www.youtube.com/watch?v=${videoId}`,
                  thumbnail: info.thumbnail || info.image || '',
                  source: 'youtube',
                  isLive: info.seconds === 0,
                },
                requestedBy
              ),
            ],
          };
        }
      } catch {
        // Fallback to yt-dlp below
      }
    }
  }

  // Full yt-dlp extraction (handles YouTube Mix RD..., YT Playlists, SoundCloud Sets, Bandcamp, TikTok, Twitch, etc.)
  const args = ['--flat-playlist', '--dump-single-json', '--playlist-end', String(maxPlaylistItems)];
  if (options.preferSingle) {
    args.push('--no-playlist');
  }
  args.push(rawUrl);

  const data = await runYtDlpJson(args, 50000);

  if (Array.isArray(data?.entries) && data.entries.length > 0) {
    const tracks = data.entries
      .filter((e) => e && e.title !== '[Deleted video]' && e.title !== '[Private video]')
      .map((e) => {
        const entryUrl =
          e.webpage_url ||
          (e.url && isUrl(e.url)
            ? e.url
            : e.id && source === 'youtube'
              ? `https://www.youtube.com/watch?v=${e.id}`
              : rawUrl);
        const thumb =
          e.thumbnail ||
          (Array.isArray(e.thumbnails) && e.thumbnails.length > 0
            ? e.thumbnails[e.thumbnails.length - 1].url
            : '') ||
          (e.id && source === 'youtube' ? `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg` : '');
        return normalizeTrack(
          {
            title: e.title || 'Unknown Track',
            artist: e.uploader || e.channel || e.artist || data.uploader || '',
            durationSec: Number(e.duration || 0),
            url: entryUrl,
            resolvedUrl: entryUrl,
            thumbnail: thumb,
            source,
            isLive: Boolean(e.is_live),
          },
          requestedBy
        );
      });

    if (tracks.length === 0) {
      throw new Error('This playlist or mix has no playable public tracks.');
    }

    return {
      isPlaylist: tracks.length > 1 || hasListParam,
      playlistName: data.title || 'Imported Mix',
      source,
      coverUrl: data.thumbnails?.[data.thumbnails.length - 1]?.url || tracks[0].thumbnail || '',
      tracks,
    };
  }

  // Single media entry from yt-dlp
  const singleUrl = data.webpage_url || rawUrl;
  return {
    isPlaylist: false,
    playlistName: null,
    source,
    coverUrl: data.thumbnail || '',
    tracks: [
      normalizeTrack(
        {
          title: data.title || 'Web Audio',
          artist: data.uploader || data.channel || data.artist || '',
          durationSec: Number(data.duration || 0),
          url: singleUrl,
          resolvedUrl: singleUrl,
          thumbnail: data.thumbnail || '',
          source,
          isLive: Boolean(data.is_live),
        },
        requestedBy
      ),
    ],
  };
}

/**
 * Master entry point: resolves ANY link (YouTube, YT Mix, Spotify, Apple Music, Deezer,
 * SoundCloud, Bandcamp, Twitch, TikTok, Direct Audio) OR ANY plain word / search query!
 */
export async function resolveQuery(input, requestedBy = null, options = {}) {
  const query = String(input || '').trim();
  if (!query) throw new Error('Please provide a song name, search phrase, or link.');

  // 1. Built-in Radio shortcut (e.g. "radio:lofi")
  if (query.startsWith('radio:')) {
    const id = query.slice(6).trim().toLowerCase();
    const station = RADIO_MAP[id] || RADIO_STATIONS[0];
    return {
      isPlaylist: false,
      playlistName: null,
      source: 'radio',
      coverUrl: station.thumbnail,
      tracks: [
        normalizeTrack(
          {
            title: `${station.emoji} ${station.name}`,
            artist: `Noobify 24/7 Radio • ${station.genre}`,
            durationSec: 0,
            url: station.url,
            resolvedUrl: station.url,
            streamQuery: station.fallbackQuery,
            thumbnail: station.thumbnail,
            source: 'radio',
            isLive: true,
            isDirect: true,
          },
          requestedBy
        ),
      ],
    };
  }

  // 2. Spotify URI or URL
  if (/^(spotify:|https?:\/\/(open\.spotify\.com|spotify\.link|spoti\.fi))/i.test(query)) {
    return resolveSpotifyUrl(query, requestedBy);
  }

  // 3. Direct Audio URL / Discord Attachment / Icecast stream
  if (isUrl(query)) {
    const lower = query.toLowerCase();

    if (lower.includes('deezer.com') || lower.includes('deezer.page.link')) {
      return resolveDeezerUrl(query, requestedBy);
    }

    if (lower.includes('music.apple.com')) {
      return resolveAppleMusicUrl(query, requestedBy);
    }

    if (DIRECT_AUDIO_EXT_RE.test(query) || lower.includes('cdn.discordapp.com/attachments/')) {
      const fileName = decodeURIComponent(
        query.split('?')[0].split('/').pop() || 'Direct Audio Stream'
      ).replace(/\.[^.]+$/, '');
      return {
        isPlaylist: false,
        playlistName: null,
        source: 'direct',
        coverUrl: '',
        tracks: [
          normalizeTrack(
            {
              title: fileName,
              artist: 'Direct Audio URL',
              durationSec: 0,
              url: query,
              resolvedUrl: query,
              source: 'direct',
              isDirect: true,
            },
            requestedBy
          ),
        ],
      };
    }

    return resolveYouTubeOrYtDlpUrl(query, requestedBy, options);
  }

  // 4. Plain word / search phrase
  const results = await searchTracks(query, 1);
  if (results.length === 0) {
    throw new Error(`No results found for "${query}".`);
  }
  const top = { ...results[0], requestedBy };
  return {
    isPlaylist: false,
    playlistName: null,
    source: 'youtube',
    coverUrl: top.thumbnail,
    tracks: [top],
  };
}

/**
 * Fetches related tracks for Autoplay using YouTube's RD<videoId> radio mix.
 */
export async function fetchRelatedTracks(currentTrack, excludeUrls = new Set()) {
  try {
    const videoUrl = currentTrack.resolvedUrl || currentTrack.url;
    const videoId = extractYouTubeVideoId(videoUrl);
    if (!videoId) {
      // Fallback: search similar by artist
      const searchSeed = currentTrack.artist || currentTrack.title;
      const results = await searchTracks(`${searchSeed} mix`, 8);
      return results.filter((t) => !excludeUrls.has(t.url));
    }

    const mixUrl = `https://www.youtube.com/watch?v=${videoId}&list=RD${videoId}`;
    const resolved = await resolveYouTubeOrYtDlpUrl(mixUrl, { id: 'autoplay', tag: 'Noobify Autoplay' }, { maxPlaylistItems: 12 });
    return resolved.tracks.filter((t) => t.url !== videoUrl && !excludeUrls.has(t.url));
  } catch {
    return [];
  }
}
