/**
 * Free Synced LRC & Plain Lyrics Service (LRCLIB.net + lyrics.ovh fallback)
 * Zero API keys required!
 */

const LRCLIB_UA = 'Noobify/1.0.0 (https://github.com/RashminaFdo/noobify)';

/**
 * Strips noisy YouTube tags like (Official Music Video), [Lyrics], ft., HD, 4K, etc.
 */
export function cleanTrackQuery(rawTitle, rawArtist = '') {
  let title = String(rawTitle || '').trim();
  let artist = String(rawArtist || '').trim();

  // Strip common YouTube noise
  title = title
    .replace(/\[[^\]]*(official|video|audio|lyrics?|mv|hd|4k|hq|visualizer|live|remix|version|explicit|clean|prod\.?)[^\]]*\]/gi, '')
    .replace(/\([^)]*(official|video|audio|lyrics?|mv|hd|4k|hq|visualizer|explicit|clean|prod\.?|feat\.?|ft\.?)[^)]*\)/gi, '')
    .replace(/\b(official\s+(music\s+)?video|official\s+audio|lyric\s+video|full\s+song|4k\s+remaster)\b/gi, '')
    .replace(/[|•].*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Clean "- Topic" / "VEVO" from YouTube channels
  artist = artist
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/Official$/i, '')
    .trim();

  // If title is "Artist - Song", split cleanly
  if (title.includes(' - ')) {
    const [left, ...rest] = title.split(' - ');
    const right = rest.join(' - ').trim();
    if (left.trim().length >= 2 && right.length >= 2) {
      if (!artist || artist.toLowerCase().includes(left.trim().toLowerCase()) || artist.length > 35) {
        artist = left.trim();
        title = right;
      } else if (left.trim().toLowerCase() === artist.toLowerCase()) {
        title = right;
      }
    }
  }

  return { title: title || String(rawTitle || '').trim(), artist };
}

/**
 * Parses LRC format: "[01:23.45] Some lyric line" -> sorted [{ timeMs, text }]
 */
export function parseLrc(lrcString) {
  if (!lrcString || typeof lrcString !== 'string') return [];
  const lines = [];
  const rowRe = /^\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)$/;

  for (const rawLine of lrcString.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Support multiple timestamps per line like [00:12.00][01:12.00] Chorus
    const timestamps = [];
    let remainder = trimmed;
    while (true) {
      const m = remainder.match(/^\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]\s*/);
      if (!m) break;
      const mins = Number(m[1]);
      const secs = Number(m[2]);
      const fracStr = (m[3] || '0').padEnd(3, '0').slice(0, 3);
      const ms = mins * 60000 + secs * 1000 + Number(fracStr);
      timestamps.push(ms);
      remainder = remainder.slice(m[0].length);
    }

    if (timestamps.length > 0) {
      const text = remainder.trim() || '♪';
      for (const timeMs of timestamps) {
        lines.push({ timeMs, text });
      }
    } else {
      const m = trimmed.match(rowRe);
      if (m) {
        const ms = Number(m[1]) * 60000 + Number(m[2]) * 1000 + Number((m[3] || '0').padEnd(3, '0').slice(0, 3));
        lines.push({ timeMs: ms, text: m[4].trim() || '♪' });
      }
    }
  }

  lines.sort((a, b) => a.timeMs - b.timeMs);
  return lines;
}

/**
 * Returns the active LRC line index for a given playback position in milliseconds.
 */
export function getActiveLrcIndex(lines, currentMs) {
  if (!Array.isArray(lines) || lines.length === 0) return -1;
  let active = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].timeMs <= currentMs + 250) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}

async function queryLrcLib(params) {
  const qs = new URLSearchParams(params);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`https://lrclib.net/api/search?${qs.toString()}`, {
      signal: controller.signal,
      headers: { 'User-Agent': LRCLIB_UA },
    });
    if (!res.ok) return [];
    const json = await res.json();
    return Array.isArray(json) ? json : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

function pickBestLrcResult(results, durationSec = 0) {
  if (!results || results.length === 0) return null;

  // Prefer entries with syncedLyrics, and closest duration match
  let best = null;
  let bestScore = -Infinity;

  for (const r of results) {
    if (!r.syncedLyrics && !r.plainLyrics) continue;
    let score = 0;
    if (r.syncedLyrics) score += 100;
    if (r.plainLyrics) score += 20;
    if (durationSec > 10 && Number.isFinite(r.duration)) {
      const diff = Math.abs(r.duration - durationSec);
      score -= Math.min(60, diff * 1.5);
    }
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best;
}

/**
 * Fetches lyrics (prefers time-synced LRC from LRCLIB.net, falls back to plain lyrics / lyrics.ovh).
 */
export async function fetchLyrics(rawTitle, rawArtist = '', durationSec = 0) {
  const { title, artist } = cleanTrackQuery(rawTitle, rawArtist);

  // 1. Structured search on LRCLIB
  let results = [];
  if (title && artist) {
    results = await queryLrcLib({ track_name: title, artist_name: artist });
  }
  // 2. General search on LRCLIB
  if (results.length === 0) {
    const q = artist ? `${artist} ${title}` : title;
    results = await queryLrcLib({ q });
  }
  // 3. Title-only search on LRCLIB
  if (results.length === 0 && title) {
    results = await queryLrcLib({ q: title });
  }

  const best = pickBestLrcResult(results, durationSec);
  if (best) {
    const syncedLines = best.syncedLyrics ? parseLrc(best.syncedLyrics) : [];
    const plainLines = best.plainLyrics
      ? best.plainLyrics
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : syncedLines.map((l) => l.text);

    return {
      found: true,
      trackName: best.trackName || title,
      artistName: best.artistName || artist,
      albumName: best.albumName || '',
      durationSec: best.duration || durationSec,
      synced: syncedLines.length > 0,
      syncedLines,
      plainLyrics: best.plainLyrics || plainLines.join('\n'),
      plainLines,
      source: 'LRCLIB.net',
    };
  }

  // 4. Fallback: lyrics.ovh free plain lyrics API
  if (artist && title) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(
        `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`,
        { signal: controller.signal }
      );
      clearTimeout(timeout);
      if (res.ok) {
        const data = await res.json();
        if (data?.lyrics) {
          const plainLines = data.lyrics
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          return {
            found: true,
            trackName: title,
            artistName: artist,
            albumName: '',
            durationSec,
            synced: false,
            syncedLines: [],
            plainLyrics: data.lyrics.trim(),
            plainLines,
            source: 'lyrics.ovh',
          };
        }
      }
    } catch {
      // ignore fallback errors
    }
  }

  return {
    found: false,
    trackName: title,
    artistName: artist,
    synced: false,
    syncedLines: [],
    plainLyrics: '',
    plainLines: [],
    source: null,
  };
}
