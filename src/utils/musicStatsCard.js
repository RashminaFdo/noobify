import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { BRAND } from '../config/constants.js';
import { getDjTier, getMusicRoast } from '../config/roasts.js';
import { truncate } from './time.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOGO_PATH = path.resolve(__dirname, '../assets/noobify-logo.jpg');
const NOOBIFY_LOGO_URI = fs.existsSync(LOGO_PATH)
  ? `data:image/jpeg;base64,${fs.readFileSync(LOGO_PATH).toString('base64')}`
  : null;

const LINUX_FONT_PATHS = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
];
const EXISTING_FONT_FILES = LINUX_FONT_PATHS.filter((p) => fs.existsSync(p));
const FONT = 'DejaVu Sans, Segoe UI, Arial, sans-serif';

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function fetchImageDataUri(url) {
  if (!url) return null;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || 'image/png';
    const buf = Buffer.from(await res.arrayBuffer());
    return `data:${contentType};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * Generates a high-DPI 960x540 Shareable "Noobify Wrapped" DJ Dossier PNG Card!
 */
export async function generateMusicStatsCard({ displayName, avatarUrl, stats }) {
  const avatarUri = (await fetchImageDataUri(avatarUrl)) || NOOBIFY_LOGO_URI;
  const djTier = getDjTier(stats.totalMinutes, stats.totalPlaylists);
  const topTrackPlays = stats.topTracks?.[0]?.plays || 0;
  const roast = getMusicRoast({
    totalMinutes: stats.totalMinutes,
    totalTracks: stats.totalTracks,
    playlistsCreated: stats.totalPlaylists,
    topTrackPlays,
  });

  const topTracksRows = (stats.topTracks || []).slice(0, 4).map((t, i) => {
    const y = 304 + i * 38;
    return `
      <rect x="44" y="${y - 22}" width="424" height="32" rx="8" fill="#151E30"/>
      <text x="60" y="${y}" fill="${BRAND.HEX.CYAN}" font-family="${FONT}" font-size="14" font-weight="700">#${i + 1}</text>
      <text x="92" y="${y}" fill="${BRAND.HEX.WHITE}" font-family="${FONT}" font-size="14" font-weight="600">${escapeXml(truncate(t.title, 31))}</text>
      <text x="454" y="${y}" text-anchor="end" fill="${BRAND.HEX.MAGENTA}" font-family="${FONT}" font-size="13" font-weight="700">${t.plays}x</text>
    `;
  });

  const topArtistsRows = (stats.topArtists || []).slice(0, 4).map((a, i) => {
    const y = 304 + i * 38;
    return `
      <rect x="492" y="${y - 22}" width="424" height="32" rx="8" fill="#151E30"/>
      <text x="508" y="${y}" fill="${BRAND.HEX.MAGENTA}" font-family="${FONT}" font-size="14" font-weight="700">#${i + 1}</text>
      <text x="540" y="${y}" fill="${BRAND.HEX.WHITE}" font-family="${FONT}" font-size="14" font-weight="600">${escapeXml(truncate(a.artist, 31))}</text>
      <text x="902" y="${y}" text-anchor="end" fill="${BRAND.HEX.CYAN}" font-family="${FONT}" font-size="13" font-weight="700">${a.plays}x</text>
    `;
  });

  const emptyTracks =
    topTracksRows.length === 0
      ? `<text x="60" y="310" fill="${BRAND.HEX.MUTED}" font-family="${FONT}" font-size="14">No tracks played yet. Run /play to start!</text>`
      : topTracksRows.join('');
  const emptyArtists =
    topArtistsRows.length === 0
      ? `<text x="508" y="310" fill="${BRAND.HEX.MUTED}" font-family="${FONT}" font-size="14">No artists logged yet.</text>`
      : topArtistsRows.join('');

  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#090D16"/>
        <stop offset="50%" stop-color="#101829"/>
        <stop offset="100%" stop-color="#160D22"/>
      </linearGradient>
      <linearGradient id="neon" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="${BRAND.HEX.CYAN}"/>
        <stop offset="100%" stop-color="${BRAND.HEX.MAGENTA}"/>
      </linearGradient>
      <clipPath id="avClip"><circle cx="88" cy="84" r="40"/></clipPath>
      <clipPath id="lgClip"><circle cx="904" cy="60" r="24"/></clipPath>
    </defs>

    <rect width="960" height="540" rx="24" fill="url(#bg)"/>
    <rect x="2" y="2" width="956" height="536" rx="22" fill="none" stroke="url(#neon)" stroke-width="2.5"/>

    <!-- Header -->
    ${avatarUri ? `<image href="${avatarUri}" x="48" y="44" width="80" height="80" clip-path="url(#avClip)"/>` : ''}
    <circle cx="88" cy="84" r="40" fill="none" stroke="url(#neon)" stroke-width="3"/>

    <text x="148" y="66" fill="${BRAND.HEX.CYAN}" font-family="${FONT}" font-size="13" font-weight="700" letter-spacing="2">NOOBVERSE MUSIC DOSSIER  •  NOOBIFY WRAPPED</text>
    <text x="148" y="102" fill="${BRAND.HEX.WHITE}" font-family="${FONT}" font-size="30" font-weight="700">${escapeXml(truncate(displayName, 24))}</text>
    <text x="148" y="126" fill="${djTier.color}" font-family="${FONT}" font-size="15" font-weight="700">TIER: ${escapeXml(djTier.tier)}</text>

    ${NOOBIFY_LOGO_URI ? `<image href="${NOOBIFY_LOGO_URI}" x="880" y="36" width="48" height="48" clip-path="url(#lgClip)"/>` : ''}
    <circle cx="904" cy="60" r="24" fill="none" stroke="url(#neon)" stroke-width="2"/>

    <!-- Stat Tiles -->
    <rect x="44" y="152" width="206" height="84" rx="14" fill="#121A2B" stroke="#22314C"/>
    <text x="64" y="182" fill="${BRAND.HEX.MUTED}" font-family="${FONT}" font-size="12" font-weight="700">MINUTES STREAMED</text>
    <text x="64" y="218" fill="${BRAND.HEX.CYAN}" font-family="${FONT}" font-size="30" font-weight="700">${stats.totalMinutes}</text>

    <rect x="266" y="152" width="206" height="84" rx="14" fill="#121A2B" stroke="#22314C"/>
    <text x="286" y="182" fill="${BRAND.HEX.MUTED}" font-family="${FONT}" font-size="12" font-weight="700">TRACKS PLAYED</text>
    <text x="286" y="218" fill="${BRAND.HEX.WHITE}" font-family="${FONT}" font-size="30" font-weight="700">${stats.totalTracks}</text>

    <rect x="488" y="152" width="206" height="84" rx="14" fill="#121A2B" stroke="#22314C"/>
    <text x="508" y="182" fill="${BRAND.HEX.MUTED}" font-family="${FONT}" font-size="12" font-weight="700">PLAYLISTS CREATED</text>
    <text x="508" y="218" fill="${BRAND.HEX.MAGENTA}" font-family="${FONT}" font-size="30" font-weight="700">${stats.totalPlaylists} <tspan font-size="14" fill="${BRAND.HEX.MUTED}">(${stats.publicPlaylists} pub)</tspan></text>

    <rect x="710" y="152" width="206" height="84" rx="14" fill="#121A2B" stroke="#22314C"/>
    <text x="730" y="182" fill="${BRAND.HEX.MUTED}" font-family="${FONT}" font-size="12" font-weight="700">PLAYLIST PLAYS</text>
    <text x="730" y="218" fill="${BRAND.HEX.GREEN}" font-family="${FONT}" font-size="30" font-weight="700">${stats.totalPlaylistPlays}</text>

    <!-- Columns -->
    <text x="44" y="268" fill="${BRAND.HEX.CYAN}" font-family="${FONT}" font-size="14" font-weight="700" letter-spacing="1.2">TOP TRACKS</text>
    ${emptyTracks}

    <text x="492" y="268" fill="${BRAND.HEX.MAGENTA}" font-family="${FONT}" font-size="14" font-weight="700" letter-spacing="1.2">TOP ARTISTS</text>
    ${emptyArtists}

    <!-- Roast Footer -->
    <rect x="44" y="458" width="872" height="54" rx="12" fill="#161227" stroke="${BRAND.HEX.MAGENTA}" stroke-opacity="0.5"/>
    <text x="64" y="490" fill="${BRAND.HEX.WHITE}" font-family="${FONT}" font-size="14.5" font-weight="600">🔥 ${escapeXml(truncate(roast, 92))}</text>
  </svg>
  `;

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 960 },
    font: {
      fontFiles: EXISTING_FONT_FILES,
      loadSystemFonts: true,
      defaultFontFamily: 'DejaVu Sans',
    },
  });

  return resvg.render().asPng();
}
