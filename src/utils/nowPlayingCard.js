import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { AUDIO_FILTERS, BRAND, SOURCE_BADGES } from '../config/constants.js';
import { formatDuration, formatTimestampMs, truncate } from './time.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOGO_PATH = path.resolve(__dirname, '../assets/noobify-logo.jpg');

function getLogoDataUri() {
  try {
    if (fs.existsSync(LOGO_PATH)) {
      return `data:image/jpeg;base64,${fs.readFileSync(LOGO_PATH).toString('base64')}`;
    }
  } catch {
    // ignore
  }
  return null;
}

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
    const timeout = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || 'image/jpeg';
    const buf = Buffer.from(await res.arrayBuffer());
    return `data:${contentType};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * Generates a crisp, ultra-clean 960x360 Spotify-inspired Now Playing card PNG via @resvg/resvg-js.
 */
export async function generateNowPlayingCard({
  track,
  currentMs = 0,
  volume = 100,
  filterKey = 'off',
  loopMode = 'off',
  mode247 = false,
  autoplay = false,
  paused = false,
  queueLength = 0,
}) {
  const coverUri = (await fetchImageDataUri(track.thumbnail)) || getLogoDataUri();
  const sourceInfo = SOURCE_BADGES[track.source] || SOURCE_BADGES.other;
  const filterInfo = AUDIO_FILTERS[filterKey] || AUDIO_FILTERS.off;

  const title = escapeXml(truncate(track.title || 'Unknown Track', 34));
  const artist = escapeXml(truncate(track.artist || 'Noobverse Audio Engine', 42));
  const requester = escapeXml(truncate(track.requestedBy?.tag || 'Noobverse Member', 24));

  const totalSec = Number(track.durationSec || 0);
  const progressRatio = totalSec > 0 ? Math.min(1, Math.max(0, currentMs / (totalSec * 1000))) : 1;
  const barX = 344;
  const barWidth = 572;
  const filledWidth = Math.max(14, Math.round(barWidth * progressRatio));

  const curTimeLabel = track.isLive ? 'LIVE' : formatTimestampMs(currentMs);
  const totalTimeLabel = track.isLive ? '24/7' : formatDuration(totalSec);

  const rightMeta = escapeXml(
    `${sourceInfo.label}  •  ${queueLength > 0 ? `${queueLength} Up Next` : 'Queue Empty'}`
  );

  // Clean minimal status pills (only Volume + active states)
  const pills = [{ text: `Vol ${volume}%`, accent: false }];
  if (filterKey !== 'off') pills.push({ text: `FX ${truncate(filterInfo.label, 12)}`, accent: true });
  if (loopMode !== 'off') pills.push({ text: loopMode === 'track' ? 'Loop 1' : 'Loop All', accent: true });
  if (mode247) pills.push({ text: '24/7', accent: true });
  if (autoplay) pills.push({ text: 'Autoplay', accent: false });

  let pillX = barX;
  const pillSvgs = pills
    .slice(0, 4)
    .map((p) => {
      const w = Math.round(p.text.length * 8.6 + 26);
      const fill = p.accent ? '#162833' : '#1B2230';
      const stroke = p.accent ? BRAND.HEX.CYAN : '#2B3548';
      const textFill = p.accent ? BRAND.HEX.CYAN : '#D5DCE8';
      const svg = `
        <rect x="${pillX}" y="284" width="${w}" height="32" rx="16" fill="${fill}" stroke="${stroke}" stroke-width="1"/>
        <text x="${pillX + w / 2}" y="305" text-anchor="middle" fill="${textFill}" font-family="${FONT}" font-size="14" font-weight="700">${escapeXml(p.text)}</text>
      `;
      pillX += w + 10;
      return svg;
    })
    .join('');

  const statusColor = paused ? '#FFB800' : BRAND.HEX.CYAN;

  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="960" height="360" viewBox="0 0 960 360">
    <defs>
      <clipPath id="cardClip"><rect width="960" height="360" rx="24"/></clipPath>
      <clipPath id="coverClip"><rect x="44" y="48" width="264" height="264" rx="18"/></clipPath>
      <linearGradient id="accentGrad" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="${BRAND.HEX.CYAN}"/>
        <stop offset="100%" stop-color="${BRAND.HEX.MAGENTA}"/>
      </linearGradient>
      <linearGradient id="sideAccent" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${BRAND.HEX.CYAN}"/>
        <stop offset="100%" stop-color="${BRAND.HEX.MAGENTA}"/>
      </linearGradient>
    </defs>

    <g clip-path="url(#cardClip)">
      <rect width="960" height="360" fill="#11151E"/>
      <rect x="0" y="0" width="7" height="360" fill="url(#sideAccent)"/>
    </g>
    <rect x="0.5" y="0.5" width="959" height="359" rx="24" fill="none" stroke="#242B3B" stroke-width="1"/>

    <!-- Album Art -->
    <rect x="44" y="48" width="264" height="264" rx="18" fill="#1B2230"/>
    ${coverUri ? `<image href="${coverUri}" x="44" y="48" width="264" height="264" preserveAspectRatio="xMidYMid slice" clip-path="url(#coverClip)"/>` : ''}
    <rect x="44" y="48" width="264" height="264" rx="18" fill="none" stroke="#2D3648" stroke-width="1.5"/>

    <!-- Top Status Row -->
    <circle cx="${barX + 7}" cy="64" r="6" fill="${statusColor}"/>
    <text x="${barX + 22}" y="70" fill="${statusColor}" font-family="${FONT}" font-size="15" font-weight="700" letter-spacing="1.8">${paused ? 'PAUSED' : 'NOW PLAYING'}</text>
    <text x="${barX + barWidth}" y="70" text-anchor="end" fill="#8B98B0" font-family="${FONT}" font-size="15" font-weight="600">${rightMeta}</text>

    <!-- Track Title & Artist -->
    <text x="${barX}" y="132" fill="#FFFFFF" font-family="${FONT}" font-size="38" font-weight="700">${title}</text>
    <text x="${barX}" y="170" fill="#9AA8BF" font-family="${FONT}" font-size="22" font-weight="500">${artist}</text>

    <!-- Progress Bar -->
    <rect x="${barX}" y="214" width="${barWidth}" height="10" rx="5" fill="#232B3A"/>
    <rect x="${barX}" y="214" width="${filledWidth}" height="10" rx="5" fill="url(#accentGrad)"/>
    <circle cx="${barX + filledWidth}" cy="219" r="9" fill="#FFFFFF"/>

    <!-- Timestamps -->
    <text x="${barX}" y="252" fill="#DCE3F0" font-family="${FONT}" font-size="17" font-weight="700">${escapeXml(curTimeLabel)}</text>
    <text x="${barX + barWidth}" y="252" text-anchor="end" fill="#9AA8BF" font-family="${FONT}" font-size="17" font-weight="600">${escapeXml(totalTimeLabel)}</text>

    <!-- Bottom Pills & Requester -->
    ${pillSvgs}
    <text x="${barX + barWidth}" y="305" text-anchor="end" fill="#7D8BA3" font-family="${FONT}" font-size="14" font-weight="500">By ${requester}</text>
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
