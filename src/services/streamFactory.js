import { spawn } from 'node:child_process';
import { createAudioResource, StreamType } from '@discordjs/voice';
import { buildYtDlpBaseArgs, ensureYtDlp, getFfmpegPath, runYtDlpText } from './binaries.js';
import { resolvePlayableUrl } from './resolver.js';
import { AUDIO_FILTERS } from '../config/constants.js';

/**
 * Safely kills a child process tree without throwing.
 */
function killProc(proc) {
  if (!proc || proc.killed) return;
  try {
    proc.kill('SIGKILL');
  } catch {
    // ignore
  }
}

/**
 * Resolves a direct streamable audio URL from yt-dlp (-g) for seeking mid-song.
 * Cached on the track object for 40 minutes.
 */
async function getDirectStreamUrl(playableUrl, track) {
  const now = Date.now();
  if (track._directStreamUrl && track._directStreamExpiresAt && now < track._directStreamExpiresAt) {
    return track._directStreamUrl;
  }

  const out = await runYtDlpText([
    '-f',
    'bestaudio[acodec=opus]/bestaudio/best',
    '--no-playlist',
    '-g',
    playableUrl,
  ]);
  const firstLine = out.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (!firstLine) {
    throw new Error('Could not extract direct audio stream URL.');
  }
  track._directStreamUrl = firstLine;
  track._directStreamExpiresAt = now + 40 * 60 * 1000;
  return firstLine;
}

/**
 * Creates a @discordjs/voice AudioResource streaming Raw 48kHz stereo PCM
 * via yt-dlp -> FFmpeg with full support for:
 *  - 18 Real-Time Studio Audio Filters (-af)
 *  - Precision mid-song Seeking (-ss)
 *  - Logarithmic 1-200% Inline Volume
 *  - Clean child-process lifecycle cleanup (zero zombie processes!)
 */
export async function createTrackResource(track, { seekSec = 0, filterKey = 'off', volume = 100 } = {}) {
  const ffmpegBin = getFfmpegPath();
  const filter = AUDIO_FILTERS[filterKey] || AUDIO_FILTERS.off;
  const playableUrl = await resolvePlayableUrl(track);

  const processes = [];
  let ffmpegArgs;

  const isDirectOrRadio = Boolean(track.isDirect || track.source === 'radio');

  if (isDirectOrRadio || seekSec > 0) {
    // Direct URL / Live Radio / Mid-song Seek -> FFmpeg reads directly with reconnect flags
    let mediaUrl = playableUrl;
    if (!isDirectOrRadio) {
      mediaUrl = await getDirectStreamUrl(playableUrl, track);
    }

    ffmpegArgs = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-reconnect',
      '1',
      '-reconnect_streamed',
      '1',
      '-reconnect_delay_max',
      '5',
    ];

    if (seekSec > 0 && !track.isLive) {
      ffmpegArgs.push('-ss', String(Math.floor(seekSec)));
    }

    ffmpegArgs.push('-i', mediaUrl);
    if (filter.ffmpegAf) {
      ffmpegArgs.push('-af', filter.ffmpegAf);
    }
    ffmpegArgs.push('-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1');

    const ffmpegProc = spawn(ffmpegBin, ffmpegArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    processes.push(ffmpegProc);

    return wrapFfmpegOutput(ffmpegProc, processes, track, volume, filter);
  }

  // Standard playback from 0:00 via yt-dlp stdout -> FFmpeg stdin (immune to IP/header 403 drops!)
  const ytdlpBin = await ensureYtDlp();
  const ytdlpArgs = [
    ...buildYtDlpBaseArgs(),
    '-f',
    'bestaudio[acodec=opus]/bestaudio/best',
    '--no-playlist',
    '--quiet',
    '-o',
    '-',
    playableUrl,
  ];

  const ytdlpProc = spawn(ytdlpBin, ytdlpArgs, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  ffmpegArgs = ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0'];
  if (filter.ffmpegAf) {
    ffmpegArgs.push('-af', filter.ffmpegAf);
  }
  ffmpegArgs.push('-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1');

  const ffmpegProc = spawn(ffmpegBin, ffmpegArgs, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  processes.push(ytdlpProc, ffmpegProc);

  ytdlpProc.stdout.pipe(ffmpegProc.stdin);
  ytdlpProc.stdout.on('error', () => {});
  ffmpegProc.stdin.on('error', () => {});

  ytdlpProc.on('error', (err) => {
    console.error('[StreamFactory] yt-dlp spawn error:', err.message);
    killProc(ffmpegProc);
  });

  ytdlpProc.stderr.on('data', (chunk) => {
    const msg = chunk.toString('utf8').trim();
    if (msg && msg.toLowerCase().includes('error')) {
      console.error('[yt-dlp]', msg);
    }
  });

  return wrapFfmpegOutput(ffmpegProc, processes, track, volume, filter);
}

function wrapFfmpegOutput(ffmpegProc, processes, track, volume, filter) {
  ffmpegProc.stderr.on('data', (chunk) => {
    const msg = chunk.toString('utf8').trim();
    if (msg && !msg.includes('Broken pipe')) {
      console.error('[ffmpeg]', msg);
    }
  });

  ffmpegProc.on('error', (err) => {
    console.error('[StreamFactory] FFmpeg spawn error:', err.message);
  });

  const resource = createAudioResource(ffmpegProc.stdout, {
    inputType: StreamType.Raw,
    inlineVolume: true,
    metadata: track,
  });

  if (resource.volume) {
    resource.volume.setVolume(computeLogVolume(volume));
  }

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    for (const p of processes) {
      killProc(p);
    }
  };

  ffmpegProc.stdout.once('close', cleanup);

  return {
    resource,
    filter,
    cleanup,
    ffmpegProc,
  };
}

export function computeLogVolume(percent) {
  const clamped = Math.min(200, Math.max(0, Number(percent) || 0));
  if (clamped === 0) return 0;
  return Math.pow(clamped / 100, 1.6);
}
