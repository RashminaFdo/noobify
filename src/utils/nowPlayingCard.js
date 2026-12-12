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
  const barWidth = 560;
  const filledWidth = Math.max(12, Math.round(barWidth * progressRatio));

  const curTimeLabel = track.isLive ? 'LIVE' : formatTimestampMs(currentMs);
  const totalTimeLabel = track.isLive ? '24/7 STREAM' : formatDuration(totalSec);

  // Build status pills
  const pills = [];
  pills.push({ text: sourceInfo.label, color: sourceInfo.color });
  if (filterKey !== 'off') pills.push({ text: `FX: ${filterInfo.label.toUpperCase()}`, color: BRAND.HEX.MAGENTA });
  if (mode247) pills.push({ text: '24/7 ON', color: BRAND.HEX.CYAN });
  if (loopMode !== 'off') pills.push({ text: `LOOP: ${loopMode.toUpperCase()}`, color: BRAND.HEX.GREEN });
  if (autoplay) pills.push({ text: 'AUTOPLAY', color: BRAND.HEX.GOLD });
  if (paused) pills.push({ text: 'PAUSED', color: '#FF4655' });

  let pillX = 330;
  const pillSvgs = pills
    .slice(0, 4)
    .map((p) => {
      const w = Math.max(82, p.text.length * 8.2 + 24);
      const svg = `
        <rect x="${pillX}" y="42" width="${w}" height="26" rx="13" fill="${p.color}22" stroke="${p.color}" stroke-width="1.2"/>
        <text x="${pillX + w / 2}" y="59" text-anchor="middle" fill="${p.color}" font-family="${FONT}" font-size="11.5" font-weight="700" letter-spacing="0.8">${escapeXml(p.text)}</text>
      `;
      pillX += w + 10;
      return svg;
    })
    .join('');

  // Decorative cyber equalizer bars
  const eqHeights = [18, 34, 24, 46, 32, 52, 26, 40, 20, 36, 48, 28, 22, 42, 30, 18];
  const eqBars = eqHeights
    .map((h, i) => {
      const x = 672 + i * 16;
      const color = i < 8 ? BRAND.HEX.CYAN : BRAND.HEX.MAGENTA;
      return `<rect x="${x}" y="${162 - h}" width="8" height="${h}" rx="4" fill="${color}" opacity="0.28"/>`;
    })
    .join('');

  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="960" height="360" viewBox="0 0 960 360">
    <defs>
      <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#090D16"/>
        <stop offset="50%" stop-color="#101726"/>
        <stop offset="100%" stop-color="#140D20"/>
      </linearGradient>
      <linearGradient id="neonGrad" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="${BRAND.HEX.CYAN}"/>
        <stop offset="100%" stop-color="${BRAND.HEX.MAGENTA}"/>
      </linearGradient>
      <clipPath id="coverClip">
        <rect x="40" y="46" width="236" height="236" rx="22"/>
      </clipPath>
      <clipPath id="logoClip">
        <circle cx="912" cy="48" r="22"/>
      </clipPath>
    </defs>

    <!-- Background Frame -->
    <rect width="960" height="360" rx="24" fill="url(#bgGrad)"/>
    <rect x="2" y="2" width="956" height="356" rx="22" fill="none" stroke="url(#neonGrad)" stroke-width="2.5" opacity="0.85"/>

    <!-- Subtle Cyber Grid Accent -->
    <circle cx="90" cy="40" r="180" fill="${BRAND.HEX.CYAN}" opacity="0.06"/>
    <circle cx="880" cy="320" r="210" fill="${BRAND.HEX.MAGENTA}" opacity="0.07"/>

    <!-- HUD Corner Brackets -->
    <path d="M 22 44 L 22 22 L 44 22" fill="none" stroke="${BRAND.HEX.CYAN}" stroke-width="3" stroke-linecap="round"/>
    <path d="M 938 316 L 938 338 L 916 338" fill="none" stroke="${BRAND.HEX.MAGENTA}" stroke-width="3" stroke-linecap="round"/>

    <!-- Vinyl Disc Peeking Behind Cover Art -->
    <circle cx="242" cy="164" r="98" fill="#0B0E14" stroke="#28354B" stroke-width="2"/>
    <circle cx="242" cy="164" r="76" fill="none" stroke="#1E293B" stroke-width="1.5"/>
    <circle cx="242" cy="164" r="54" fill="none" stroke="#1E293B" stroke-width="1.5"/>
    <circle cx="242" cy="164" r="24" fill="url(#neonGrad)" opacity="0.85"/>
    <circle cx="242" cy="164" r="8" fill="#0B0E14"/>

    <!-- Album Cover Art -->
    <rect x="38" y="44" width="240" height="240" rx="24" fill="#121824" stroke="url(#neonGrad)" stroke-width="2.5"/>
    ${coverUri ? `<image href="${coverUri}" x="40" y="46" width="236" height="236" preserveAspectRatio="xMidYMid slice" clip-path="url(#coverClip)"/>` : ''}

    <!-- Decorative Equalizer Bars -->
    ${eqBars}

    <!-- Status Pills -->
    ${pillSvgs}

    <!-- Top Right Noobify Logo Emblem -->
    ${NOOBIFY_LOGO_URI ? `<image href="${NOOBIFY_LOGO_URI}" x="890" y="26" width="44" height="44" clip-path="url(#logoClip)"/>` : ''}
    <circle cx="912" cy="48" r="22" fill="none" stroke="url(#neonGrad)" stroke-width="1.8"/>

    <!-- Track Title & Artist -->
    <text x="330" y="122" fill="${BRAND.HEX.WHITE}" font-family="${FONT}" font-size="30" font-weight="700">${title}</text>
    <text x="330" y="156" fill="${BRAND.HEX.CYAN}" font-family="${FONT}" font-size="18" font-weight="600">${artist}</text>

    <!-- Progress Bar -->
    <rect x="330" y="210" width="${barWidth}" height="12" rx="6" fill="#1E293B"/>
    <rect x="330" y="210" width="${filledWidth}" height="12" rx="6" fill="url(#neonGrad)"/>
    <circle cx="${330 + filledWidth}" cy="216" r="8" fill="${BRAND.HEX.WHITE}" stroke="${BRAND.HEX.MAGENTA}" stroke-width="2.5"/>

    <!-- Timestamps -->
    <text x="330" y="246" fill="${BRAND.HEX.MUTED}" font-family="${FONT}" font-size="14" font-weight="700">${escapeXml(curTimeLabel)}</text>
    <text x="${330 + barWidth}" y="246" text-anchor="end" fill="${BRAND.HEX.MUTED}" font-family="${FONT}" font-size="14" font-weight="700">${escapeXml(totalTimeLabel)}</text>

    <!-- Bottom Telemetry Bar -->
    <rect x="330" y="274" width="590" height="46" rx="12" fill="#121A2B" stroke="#23324D" stroke-width="1.2"/>
    <text x="350" y="302" fill="${BRAND.HEX.MUTED}" font-family="${FONT}" font-size="13.5" font-weight="600">
      REQUESTED BY <tspan fill="${BRAND.HEX.WHITE}" font-weight="700">${requester}</tspan>
    </text>
    <text x="902" y="302" text-anchor="end" fill="${BRAND.HEX.CYAN}" font-family="${FONT}" font-size="13.5" font-weight="700">
      VOL ${volume}%  •  QUEUE ${queueLength}  •  NOOBIFY
    </text>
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
