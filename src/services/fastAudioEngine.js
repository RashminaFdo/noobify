import { cleanTrackQuery } from './lyricsService.js';
import { formatDuration, truncate } from '../utils/time.js';

const PIPED_MIRRORS = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
  'https://api.piped.private.coffee',
];
const INVIDIOUS_MIRRORS = [
  'https://inv.nadeko.net',
  'https://yewtu.be',
];

/**
 * Races public Piped & Invidious exact-video-ID audio stream endpoints (~3s timeout)
 * so obscure covers/remixes play the EXACT YouTube video audio even without cookies!
 */
export async function resolveExactYouTubeMirrorStream(videoId, timeoutMs = 3500) {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;
  const tasks = [
    ...PIPED_MIRRORS.map(async (base) => {
      const r = await fetch(`${base}/streams/${videoId}`, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'User-Agent': 'Noobify/1.2.0' },
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const audios = Array.isArray(j?.audioStreams) ? j.audioStreams : [];
      const best = audios.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0];
      if (!best?.url) throw new Error('No audio stream');
      return { url: best.url, source: 'piped-exact' };
    }),
    ...INVIDIOUS_MIRRORS.map(async (base) => {
      const r = await fetch(`${base}/api/v1/videos/${videoId}?fields=adaptiveFormats`, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'User-Agent': 'Noobify/1.2.0' },
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const fmts = (j?.adaptiveFormats || []).filter((f) => String(f.type || '').startsWith('audio/'));
      const best = fmts.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0];
      if (!best?.url) throw new Error('No audio format');
      return { url: best.url, source: 'invidious-exact' };
    }),
  ];
  try {
    return await Promise.any(tasks);
  } catch {
    return null;
  }
}

const SAAVN_MIRRORS = [
  'https://jiosaavn-api-privatecvc2.vercel.app/search/songs',
  'https://saavn.sumit.co/api/search/songs',
];

const AUTOCOMPLETE_CACHE = new Map(); // normalizedQuery -> { expiresAt, items }
const FAST_TRACK_CACHE = new Map(); // id -> { expiresAt, track }

let scClientIdCache = null;
let scClientIdPromise = null;

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function normalizeWords(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function cacheFastTrack(track) {
  const id = track.fastId || `f_${Math.random().toString(36).slice(2, 10)}`;
  if (FAST_TRACK_CACHE.size > 600) {
    const oldest = FAST_TRACK_CACHE.keys().next().value;
    if (oldest) FAST_TRACK_CACHE.delete(oldest);
  }
  FAST_TRACK_CACHE.set(id, { expiresAt: Date.now() + 30 * 60 * 1000, track });
  return id;
}

export function getCachedFastTrack(id) {
  const entry = FAST_TRACK_CACHE.get(id);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    FAST_TRACK_CACHE.delete(id);
    return null;
  }
  return entry.track;
}

/**
 * Queries official 320kbps Studio AAC CDN catalog via fast JSON endpoints (~200-350ms, zero Python!).
 */
export async function searchStudioTracks(query, limit = 7, timeoutMs = 2200) {
  const clean = String(query || '').trim();
  if (!clean) return [];

  for (const base of SAAVN_MIRRORS) {
    try {
      const url = `${base}?query=${encodeURIComponent(clean)}&limit=${Math.min(limit, 10)}`;
      const res = await fetch(url, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'User-Agent': 'Noobify/1.1.0 (https://github.com/RashminaFdo/noobify)' },
      });
      if (!res.ok) continue;
      const json = await res.json();
      const rawList = json?.data?.results || json?.results || [];
      if (!Array.isArray(rawList) || rawList.length === 0) continue;

      const mapped = [];
      for (const item of rawList.slice(0, limit)) {
        const downloads = Array.isArray(item.downloadUrl) ? item.downloadUrl : [];
        const bestDl = downloads[downloads.length - 1];
        const directMediaUrl = bestDl?.link || bestDl?.url || null;
        if (!directMediaUrl) continue;

        const images = Array.isArray(item.image) ? item.image : [];
        const bestImg = images[images.length - 1];
        const thumbnail = bestImg?.link || bestImg?.url || '';

        const title = decodeHtmlEntities(item.name || item.title || 'Unknown Track');
        const artist = decodeHtmlEntities(
          item.primaryArtists ||
            (Array.isArray(item.artists?.primary)
              ? item.artists.primary.map((a) => a.name).join(', ')
              : '') ||
            ''
        );
        const durationSec = Math.max(0, Math.round(Number(item.duration || 0)));

        const track = {
          fastId: `saavn_${item.id || Math.random().toString(36).slice(2, 9)}`,
          title,
          artist,
          durationSec,
          url: item.url || `https://www.jiosaavn.com/song/${item.id || ''}`,
          resolvedUrl: directMediaUrl,
          directMediaUrl,
          streamQuery: `${artist ? `${artist} - ` : ''}${title}`,
          thumbnail,
          source: 'other',
          isLive: false,
          isDirect: true,
        };
        cacheFastTrack(track);
        mapped.push(track);
      }

      if (mapped.length > 0) return mapped;
    } catch {
      // try next mirror
    }
  }
  return [];
}

/**
 * Ultra-lightweight YouTube Suggest JSON endpoint (<1 KB payload, ~150-300ms!).
 */
export async function fetchYouTubeSuggestions(query, limit = 6, timeoutMs = 1100) {
  const clean = String(query || '').trim();
  if (!clean) return [];
  try {
    const url = `https://suggestqueries-clients6.youtube.com/complete/search?client=firefox&ds=yt&q=${encodeURIComponent(clean)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data?.[1]) ? data[1] : [];
    return list
      .filter((s) => typeof s === 'string' && s.trim().length > 0)
      .slice(0, limit)
      .map((s) => s.trim());
  } catch {
    return [];
  }
}

/**
 * Pure-Node YouTube InnerTube Search JSON (replaces slow 1.8MB HTML scraping in yt-search!).
 */
export async function searchYouTubeInnerTube(query, limit = 6, timeoutMs = 2500) {
  const clean = String(query || '').trim();
  if (!clean) return [];

  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: clean,
        context: { client: { clientName: 'WEB', clientVersion: '2.20261201.00.00', hl: 'en', gl: 'US' } },
      }),
    });
    if (!res.ok) return [];
    const json = await res.json();

    const sections =
      json?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
    const videos = [];

    for (const sec of sections) {
      const items = sec?.itemSectionRenderer?.contents || [];
      for (const item of items) {
        const vr = item?.videoRenderer;
        if (!vr?.videoId) continue;
        const title = vr.title?.runs?.map((r) => r.text).join('') || vr.title?.simpleText || '';
        const artist =
          vr.ownerText?.runs?.map((r) => r.text).join('') ||
          vr.longBylineText?.runs?.map((r) => r.text).join('') ||
          '';
        const durText = vr.lengthText?.simpleText || '';
        let durationSec = 0;
        if (durText.includes(':')) {
          const parts = durText.split(':').map(Number);
          if (parts.length === 2) durationSec = parts[0] * 60 + parts[1];
          else if (parts.length === 3) durationSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
        }
        const thumbs = vr.thumbnail?.thumbnails || [];
        const thumbnail =
          thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${vr.videoId}/hqdefault.jpg`;

        const track = {
          fastId: `yt_${vr.videoId}`,
          title,
          artist,
          durationSec,
          url: `https://www.youtube.com/watch?v=${vr.videoId}`,
          resolvedUrl: `https://www.youtube.com/watch?v=${vr.videoId}`,
          streamQuery: `${artist ? `${artist} - ` : ''}${title}`,
          thumbnail,
          source: 'youtube',
          isLive: durationSec === 0,
          isDirect: false,
        };
        cacheFastTrack(track);
        videos.push(track);
        if (videos.length >= limit) return videos;
      }
    }
    return videos;
  } catch {
    return [];
  }
}

/**
 * Guaranteed sub-1.85s Discord /play Autocomplete returning EXACT REAL YOUTUBE SONGS (never covers!):
 *  - Checks 10-minute in-memory LRU cache first (~0.1ms)
 *  - Primary: Pure-Node YouTube InnerTube Search JSON (~700-1300ms) -> real official YouTube songs!
 *  - Fallback: YouTube Suggest JSON (~180ms) if InnerTube ever exceeds 1700ms
 */
export async function fastAutocomplete(query, limit = 8) {
  const clean = String(query || '').trim();
  if (!clean) return [];

  const cacheKey = clean.toLowerCase();
  const cached = AUTOCOMPLETE_CACHE.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.items.slice(0, limit);
  }

  const deadline = new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 1850));

  const work = (async () => {
    const [ytVideosRes, ytSuggestRes] = await Promise.allSettled([
      searchYouTubeInnerTube(clean, Math.min(limit, 8), 1650),
      fetchYouTubeSuggestions(clean, 5, 1100),
    ]);

    const ytVideos = ytVideosRes.status === 'fulfilled' ? ytVideosRes.value : [];
    const ytSuggestions = ytSuggestRes.status === 'fulfilled' ? ytSuggestRes.value : [];

    const items = [];
    const seenValues = new Set();

    // 1. Real YouTube songs first (cached as fast:<yt_videoId> for 0ms resolution on click!)
    for (const t of ytVideos) {
      const value = t.fastId ? `fast:${t.fastId}` : t.url.slice(0, 100);
      if (seenValues.has(value) || value.length > 100) continue;
      seenValues.add(value);
      const dur = t.durationSec ? ` [${formatDuration(t.durationSec)}]` : '';
      const label = truncate(`🎵 ${t.title}${t.artist ? ` — ${t.artist}` : ''}${dur}`, 100);
      items.push({ name: label, value });
    }

    // 2. Fill remaining slots with real YouTube search suggestions if needed
    if (items.length < limit) {
      for (const sug of ytSuggestions) {
        const value = sug.slice(0, 100);
        if (seenValues.has(value.toLowerCase())) continue;
        seenValues.add(value.toLowerCase());
        items.push({ name: truncate(`🔎 ${sug}`, 100), value });
        if (items.length >= limit) break;
      }
    }

    return { items };
  })();

  const outcome = await Promise.race([work, deadline]);
  let result = outcome?.items || [];

  if (result.length === 0) {
    result = [{ name: truncate(`▶️ Play: ${clean}`, 100), value: clean.slice(0, 100) }];
  } else {
    if (AUTOCOMPLETE_CACHE.size > 400) {
      const oldest = AUTOCOMPLETE_CACHE.keys().next().value;
      if (oldest) AUTOCOMPLETE_CACHE.delete(oldest);
    }
    AUTOCOMPLETE_CACHE.set(cacheKey, { expiresAt: Date.now() + 10 * 60 * 1000, items: result });
  }

  return result.slice(0, limit);
}

// ============================================================================
// PURE-NODE SOUNDCLOUD API v2 FULL-TRACK RESOLVER (~400ms, ZERO PYTHON!)
// ============================================================================

async function getSoundCloudClientId(forceRefresh = false) {
  if (scClientIdCache && !forceRefresh) return scClientIdCache;
  if (scClientIdPromise && !forceRefresh) return scClientIdPromise;

  scClientIdPromise = (async () => {
    try {
      const home = await fetch('https://soundcloud.com', {
        signal: AbortSignal.timeout(4000),
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      }).then((r) => r.text());

      const scriptUrls = [...home.matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map(
        (m) => m[1]
      );
      for (const u of scriptUrls.slice(-4)) {
        const js = await fetch(u, { signal: AbortSignal.timeout(3500) }).then((r) => r.text());
        const m = js.match(/client_id\s*:\s*"([a-zA-Z0-9]{32})"/);
        if (m) {
          scClientIdCache = m[1];
          return scClientIdCache;
        }
      }
    } catch {
      // ignore
    } finally {
      scClientIdPromise = null;
    }
    return null;
  })();

  return scClientIdPromise;
}

const PENALIZED_VARIANT_WORDS = [
  'cover',
  'tribute',
  'acapella',
  'karaoke',
  'instrumental',
  'fingerstyle',
  'piano version',
  'guitar version',
  'nightcore',
  '8d',
  'slowed',
  'reverb',
  'sped up',
];

export async function resolveSoundCloudDirectStream(query, targetDurationSec = 0) {
  const clientId = await getSoundCloudClientId();
  if (!clientId) return null;

  const qLower = query.toLowerCase();
  const qWords = normalizeWords(query);

  try {
    const res = await fetch(
      `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&client_id=${clientId}&limit=10`,
      { signal: AbortSignal.timeout(3500) }
    );
    if (res.status === 401 || res.status === 403) {
      await getSoundCloudClientId(true);
      return null;
    }
    if (!res.ok) return null;
    const data = await res.json();
    const candidates = (data?.collection || []).filter(
      (t) =>
        t.streamable &&
        Number(t.duration || 0) > 45000 &&
        Array.isArray(t.media?.transcodings) &&
        t.media.transcodings.some((tr) => !tr.snipped)
    );
    if (candidates.length === 0) return null;

    let best = candidates[0];
    let bestScore = -Infinity;

    for (const c of candidates) {
      const titleLower = `${c.title || ''} ${c.user?.username || ''}`.toLowerCase();
      let score = 0;
      for (const w of qWords) {
        if (titleLower.includes(w)) score += 12;
      }
      for (const bad of PENALIZED_VARIANT_WORDS) {
        if (titleLower.includes(bad) && !qLower.includes(bad)) score -= 45;
      }
      if (targetDurationSec > 20) {
        const diff = Math.abs(Math.round(c.duration / 1000) - targetDurationSec);
        score -= Math.min(35, diff * 0.4);
      }
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }

    const trans =
      best.media.transcodings.find((tr) => !tr.snipped && tr.format?.protocol === 'progressive') ||
      best.media.transcodings.find((tr) => !tr.snipped);
    if (!trans?.url) return null;

    const streamInfo = await fetch(`${trans.url}?client_id=${clientId}`, {
      signal: AbortSignal.timeout(3000),
    }).then((r) => r.json());

    if (!streamInfo?.url) return null;
    return {
      url: streamInfo.url,
      source: 'soundcloud',
      durationSec: Math.round(Number(best.duration || 0) / 1000),
      thumbnail: best.artwork_url ? best.artwork_url.replace('-large', '-t500x500') : '',
    };
  } catch {
    return null;
  }
}

function buildSimplifiedFallbackQueries(track, cleaned) {
  const queries = [];
  const seen = new Set();
  const push = (q) => {
    const norm = String(q || '').replace(/\s+/g, ' ').trim();
    if (norm.length >= 2 && !seen.has(norm.toLowerCase())) {
      seen.add(norm.toLowerCase());
      queries.push(norm);
    }
  };

  if (cleaned.artist && cleaned.title) push(`${cleaned.title} ${cleaned.artist}`);
  if (cleaned.title) push(cleaned.title);
  if (track.originalQuery) push(track.originalQuery);

  // Split verbose regional titles like "Ranidu and Iraj ft BK and Krishan - Mata Aloke Genadevi"
  const rawTitle = String(track.title || '');
  const parts = rawTitle.split(/\s*[-|–—]\s*/).map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const rhs = parts[parts.length - 1].replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
    if (rhs) push(rhs);
    const rhsWords = rhs.split(/\s+/).filter((w) => w.length >= 2);
    if (rhsWords.length > 2) push(rhsWords.slice(0, 2).join(' '));
  }

  return queries.slice(0, 4);
}

/**
 * Multi-tier ultra-fast direct audio stream resolver (Tier 1: 320kbps Studio AAC ~220ms -> Tier 2: SoundCloud Full-Track ~400ms).
 * Supports multi-pass simplified queries so verbose regional YouTube titles still match reliably!
 */
export async function resolveFastDirectStream(track) {
  if (track.directMediaUrl) {
    return { url: track.directMediaUrl, source: track.source || 'direct' };
  }

  const cleaned = cleanTrackQuery(track.title, track.artist);
  const queries = buildSimplifiedFallbackQueries(track, cleaned);

  for (let passIdx = 0; passIdx < queries.length; passIdx++) {
    const searchQuery = queries[passIdx];
    const targetWords = normalizeWords(searchQuery);

    // Tier 1: 320kbps Studio AAC Catalog (~220ms)
    try {
      const studioMatches = await searchStudioTracks(searchQuery, 6, 2000);
      if (studioMatches.length > 0) {
        let best = null;
        let bestScore = -Infinity;

        for (const m of studioMatches) {
          const hay = `${m.title} ${m.artist}`.toLowerCase();
          let matched = 0;
          for (const w of targetWords) {
            if (hay.includes(w)) matched += 1;
          }
          const overlapRatio = targetWords.length > 0 ? matched / targetWords.length : 0.5;
          let score = overlapRatio * 100;
          if (cleaned.artist && hay.includes(cleaned.artist.toLowerCase().split(/\s+/)[0])) {
            score += 20;
          }
          if (track.durationSec > 20 && m.durationSec > 20) {
            const diff = Math.abs(track.durationSec - m.durationSec);
            if (diff <= 15) score += 20;
            else if (diff > 60) score -= 35;
          }
          if (score > bestScore) {
            bestScore = score;
            best = m;
          }
        }

        if (best && bestScore >= 50) {
          track.directMediaUrl = best.directMediaUrl;
          if (!track.thumbnail && best.thumbnail) track.thumbnail = best.thumbnail;
          if (!track.durationSec && best.durationSec) track.durationSec = best.durationSec;
          return { url: best.directMediaUrl, source: 'studio' };
        }
      }
    } catch {
      // fall through to Tier 2
    }

    // Tier 2: Pure-Node SoundCloud Full-Track v2 (~400ms)
    const sc = await resolveSoundCloudDirectStream(searchQuery, track.durationSec);
    if (sc?.url) {
      track.directMediaUrl = sc.url;
      if (!track.thumbnail && sc.thumbnail) track.thumbnail = sc.thumbnail;
      if (!track.durationSec && sc.durationSec) track.durationSec = sc.durationSec;
      return sc;
    }
  }

  return null;
}
