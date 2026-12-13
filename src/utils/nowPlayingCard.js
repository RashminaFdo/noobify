import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { AUDIO_FILTERS, BRAND, SOURCE_BADGES } from '../config/constants.js';
import { formatDuration, formatTimestampMs, truncate } from './time.js';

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
 * Generates a high-DPI 960x360 Cyber-Neon Noobify "Now Playing" HUD PNG buffer via @resvg/resvg-js.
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
  const coverUri = (await fetchImageDataUri(track.thumbnail)) || NOOBIFY_LOGO_URI;
  const sourceInfo = SOURCE_BADGES[track.source] || SOURCE_BADGES.other;
  const filterInfo = AUDIO_FILTERS[filterKey] || AUDIO_FILTERS.off;

  const title = escapeXml(truncate(track.title || 'Unknown Track', 38));
  const artist = escapeXml(truncate(track.artist || 'Noobverse Audio Engine', 44));
  const requester = escapeXml(truncate(track.requestedBy?.tag || 'Noobverse Member', 26));

  const totalSec = Number(track.durationSec || 0);
  const progressRatio = totalSec > 0 ? Math.min(1, Math.max(0, currentMs / (totalSec * 1000))) : 1;
  const barWidth = 570;
  const filledWidth = Math.max(12, Math.round(barWidth * progressRatio));

  const curTimeLabel = track.isLive ? 'LIVE' : formatTimestampMs(currentMs);
  const totalTimeLabel = track.isLive ? '24/7 STREAM' : formatDuration(totalSec);

  // Clean status chips (plain text, no decoration)
  const chips = [sourceInfo.label];
  chips.push(paused ? 'Paused' : 'Playing');
  if (filterKey !== 'off') chips.push(`FX ${filterInfo.label}`);
  if (loopMode !== 'off') chips.push(`Loop ${loopMode}`);
  if (mode247) chips.push('24/7');
  if (autoplay) chips.push('Autoplay');

  let chipX = 350;
  const chipSvgs = chips
    .slice(0, 5)
    .map((text, i) => {
      const w = Math.round(text.length * 9.2 + 30);
      const hot = i === 1 && !paused;
      const svg = `
        <rect x="${chipX}" y="290" width="${w}" height="32" rx="16" fill="${hot ? BRAND.HEX.CYAN : '#1B212C'}"/>
        <text x="${chipX + w / 2}" y="311" text-anchor="middle" fill="${hot ? '#0A0A12' : '#C9D1DE'}" font-family="${FONT}" font-size="14" font-weight="700">${escapeXml(text)}</text>
      `;
      chipX += w + 10;
      return svg;
    })
    .join('');

  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="960" height="360" viewBox="0 0 960 360">
    <defs>
      <clipPath id="coverClip"><rect x="40" y="40" width="280" height="280" rx="20"/></clipPath>
    </defs>

    <rect width="960" height="360" rx="28" fill="#0E1116"/>
    <rect x="40" y="40" width="280" height="280" rx="20" fill="#1B212C"/>
    ${coverUri ? `<image href="${coverUri}" x="40" y="40" width="280" height="280" preserveAspectRatio="xMidYMid slice" clip-path="url(#coverClip)"/>` : ''}

    <circle cx="362" cy="62" r="5" fill="${paused ? '#FFB800' : BRAND.HEX.CYAN}"/>
    <text x="376" y="68" fill="${paused ? '#FFB800' : BRAND.HEX.CYAN}" font-family="${FONT}" font-size="15" font-weight="700" letter-spacing="2">${paused ? 'PAUSED' : 'NOW PLAYING'}</text>

    <text x="350" y="135" fill="#FFFFFF" font-family="${FONT}" font-size="38" font-weight="700">${title}</text>
    <text x="350" y="175" fill="#A6B0C0" font-family="${FONT}" font-size="22" font-weight="500">${artist}</text>

    <rect x="350" y="222" width="${barWidth}" height="8" rx="4" fill="#262C38"/>
    <rect x="350" y="222" width="${filledWidth}" height="8" rx="4" fill="${BRAND.HEX.CYAN}"/>
    <circle cx="${350 + filledWidth}" cy="226" r="9" fill="#FFFFFF"/>

    <text x="350" y="262" fill="#A6B0C0" font-family="${FONT}" font-size="16" font-weight="600">${escapeXml(curTimeLabel)}</text>
    <text x="${350 + barWidth}" y="262" text-anchor="end" fill="#A6B0C0" font-family="${FONT}" font-size="16" font-weight="600">${escapeXml(totalTimeLabel)}</text>

    ${chipSvgs}

    <text x="920" y="342" text-anchor="end" fill="#6B7587" font-family="${FONT}" font-size="13">Vol ${volume}%  •  ${queueLength} in queue  •  ${requester}</text>
  </svg>
  `;
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 760 },
    font: {
      fontFiles: EXISTING_FONT_FILES,
      loadSystemFonts: true,
      defaultFontFamily: 'DejaVu Sans',
    },
  });

  return resvg.render().asPng();
}

