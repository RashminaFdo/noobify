/**
 * Time formatting, parsing, and visual progress bar utilities.
 */

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  if (seconds === 0) return 'LIVE';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatTimestampMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Parses timestamps like:
 *  - "90" -> 90
 *  - "1:30" -> 90
 *  - "1:02:15" -> 3735
 *  - "+15" or "-15" -> relative offset from currentSec
 *  - "2m30s" -> 150
 */
export function parseSeekInput(input, currentSec = 0) {
  if (typeof input === 'number' && Number.isFinite(input)) {
    return Math.max(0, Math.floor(input));
  }
  const raw = String(input || '').trim().toLowerCase();
  if (!raw) return null;

  // Relative offset: +15, -10, +1m
  const relMatch = raw.match(/^([+-])(\d+)(s|m)?$/);
  if (relMatch) {
    const sign = relMatch[1] === '-' ? -1 : 1;
    const val = Number(relMatch[2]) * (relMatch[3] === 'm' ? 60 : 1);
    return Math.max(0, Math.floor(currentSec + sign * val));
  }

  // Colon format: mm:ss or hh:mm:ss
  if (raw.includes(':')) {
    const parts = raw.split(':').map((p) => Number(p));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) return Math.floor(parts[0] * 60 + parts[1]);
    if (parts.length === 3) return Math.floor(parts[0] * 3600 + parts[1] * 60 + parts[2]);
    return null;
  }

  // Human format: 1h2m30s, 2m10s, 45s
  const hms = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (hms && (hms[1] || hms[2] || hms[3])) {
    const h = Number(hms[1] || 0);
    const m = Number(hms[2] || 0);
    const s = Number(hms[3] || 0);
    return h * 3600 + m * 60 + s;
  }

  // Plain seconds
  const num = Number(raw);
  if (Number.isFinite(num) && num >= 0) return Math.floor(num);

  return null;
}

export function buildProgressBar(currentMs, totalSec, length = 16) {
  if (!totalSec || totalSec <= 0) {
    return `🔴 \`${'━'.repeat(length)}\` **LIVE**`;
  }
  const totalMs = totalSec * 1000;
  const ratio = Math.min(1, Math.max(0, currentMs / totalMs));
  const pos = Math.min(length - 1, Math.floor(ratio * length));
  const filled = '━'.repeat(pos);
  const empty = '─'.repeat(Math.max(0, length - pos - 1));
  return `\`${formatTimestampMs(currentMs)}\` ${filled}🔘${empty} \`${formatDuration(totalSec)}\``;
}

export function truncate(str, maxLen = 48) {
  const text = String(str || '').trim();
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}
