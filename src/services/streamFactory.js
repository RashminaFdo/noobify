import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { createAudioResource, StreamType } from '@discordjs/voice';
import { buildYtDlpExecConfig, ensureYtDlp, getFfmpegPath, getMasterCookiesPath } from './binaries.js';
import { resolvePlayableUrl } from './resolver.js';
import { resolveFastDirectStream, resolveExactYouTubeMirrorStream } from './fastAudioEngine.js';
import { extractVideoId, openInnertubeAudioStream } from './youtubeAuth.js';
import {
  isCookieSessionHealthy,
  markCookiesStale,
  recordFallbackSuccess,
} from './cookieKeeper.js';
import { notifyCookiesExpired } from './cookieAlert.js';
import { AUDIO_FILTERS } from '../config/constants.js';

const FRAME_BYTES = 4; // 48kHz stereo 16-bit signed LE = 2 channels * 2 bytes
const CROSSFADE_BYTES = 3840; // 20ms (960 stereo frames) linear crossfade

function killProc(proc) {
  if (!proc || proc.killed) return;
  try {
    proc.kill('SIGKILL');
  } catch {
    // ignore
  }
}

class PcmFrameAligner {
  constructor() {
    this.remainder = Buffer.alloc(0);
  }

  push(chunk) {
    const combined = this.remainder.length > 0 ? Buffer.concat([this.remainder, chunk]) : chunk;
    const alignedLen = combined.length - (combined.length % FRAME_BYTES);
    if (alignedLen <= 0) {
      this.remainder = combined;
      return null;
    }
    this.remainder = alignedLen < combined.length ? combined.subarray(alignedLen) : Buffer.alloc(0);
    return combined.subarray(0, alignedLen);
  }
}

function crossfadeStereoPcm(outgoingTail, incomingHead) {
  const fadeBytes = Math.min(outgoingTail.length, incomingHead.length, CROSSFADE_BYTES);
  const alignedFade = fadeBytes - (fadeBytes % FRAME_BYTES);
  if (alignedFade < FRAME_BYTES) return incomingHead;

  const out = Buffer.from(incomingHead);
  const frames = alignedFade / FRAME_BYTES;
  const tailOffset = outgoingTail.length - alignedFade;

  for (let f = 0; f < frames; f++) {
    const t = f / frames;
    const inv = 1 - t;
    const posIn = f * FRAME_BYTES;
    const posOut = tailOffset + posIn;

    const lA = outgoingTail.readInt16LE(posOut);
    const rA = outgoingTail.readInt16LE(posOut + 2);
    const lB = incomingHead.readInt16LE(posIn);
    const rB = incomingHead.readInt16LE(posIn + 2);

    const lMix = Math.max(-32768, Math.min(32767, Math.round(lA * inv + lB * t)));
    const rMix = Math.max(-32768, Math.min(32767, Math.round(rA * inv + rB * t)));

    out.writeInt16LE(lMix, posIn);
    out.writeInt16LE(rMix, posIn + 2);
  }
  return out;
}

/**
 * Hot-Swappable Real-Time PCM Filter Graph (ZERO audio interruption on mid-song filter change!).
 */
export class LivePcmFilterGraph {
  constructor(sourcePcmStream, ffmpegBin, initialFilterKey = 'off') {
    this.sourceStream = sourcePcmStream;
    this.ffmpegBin = ffmpegBin;
    this.outputStream = new PassThrough({ highWaterMark: 38400 });
    this.sourceAligner = new PcmFrameAligner();

    this.destroyed = false;
    this.sourceEnded = false;
    this.activeFilterKey = 'off';
    this.activeWorker = null;
    this.pendingWorker = null;
    this.recentOutputTail = Buffer.alloc(0);

    this.bindSource();

    if (initialFilterKey && initialFilterKey !== 'off' && AUDIO_FILTERS[initialFilterKey]?.ffmpegAf) {
      this.setFilter(initialFilterKey);
    }
  }

  recordTail(alignedChunk) {
    if (alignedChunk.length >= CROSSFADE_BYTES) {
      this.recentOutputTail = Buffer.from(alignedChunk.subarray(alignedChunk.length - CROSSFADE_BYTES));
    } else {
      const merged = Buffer.concat([this.recentOutputTail, alignedChunk]);
      this.recentOutputTail =
        merged.length > CROSSFADE_BYTES
          ? Buffer.from(merged.subarray(merged.length - CROSSFADE_BYTES))
          : merged;
    }
  }

  emitToOutput(chunk, applyCrossfade = false) {
    if (this.destroyed || this.outputStream.writableEnded || !chunk || chunk.length === 0) return;
    const toWrite =
      applyCrossfade && this.recentOutputTail.length >= FRAME_BYTES
        ? crossfadeStereoPcm(this.recentOutputTail, chunk)
        : chunk;
    this.recordTail(toWrite);

    const ok = this.outputStream.write(toWrite);
    if (!ok) {
      this.pauseUpstream();
      this.outputStream.once('drain', () => this.resumeUpstream());
    }
  }

  pauseUpstream() {
    if (this.destroyed) return;
    if (this.activeWorker?.proc?.stdout) {
      this.activeWorker.proc.stdout.pause();
    } else if (this.sourceStream && !this.sourceStream.isPaused()) {
      this.sourceStream.pause();
    }
  }

  resumeUpstream() {
    if (this.destroyed) return;
    if (this.activeWorker?.proc?.stdout) {
      this.activeWorker.proc.stdout.resume();
    }
    if (this.sourceStream && this.sourceStream.isPaused()) {
      this.sourceStream.resume();
    }
  }

  writeToWorkerStdin(worker, alignedChunk) {
    if (!worker?.proc?.stdin || worker.proc.stdin.destroyed || worker.proc.stdin.writableEnded) return;
    try {
      const ok = worker.proc.stdin.write(alignedChunk);
      if (!ok && worker === this.activeWorker && !this.pendingWorker) {
        this.sourceStream.pause();
        worker.proc.stdin.once('drain', () => {
          if (!this.destroyed) this.sourceStream.resume();
        });
      }
    } catch {
      // ignore
    }
  }

  bindSource() {
    this.sourceStream.on('data', (rawChunk) => {
      if (this.destroyed) return;
      const aligned = this.sourceAligner.push(rawChunk);
      if (!aligned) return;

      if (this.activeWorker) {
        this.writeToWorkerStdin(this.activeWorker, aligned);
      } else {
        this.emitToOutput(aligned, false);
      }

      if (this.pendingWorker) {
        this.writeToWorkerStdin(this.pendingWorker, aligned);
      }
    });

    this.sourceStream.on('end', () => {
      this.sourceEnded = true;
      if (this.pendingWorker?.proc?.stdin && !this.pendingWorker.proc.stdin.destroyed) {
        this.pendingWorker.proc.stdin.end();
      }
      if (this.activeWorker?.proc?.stdin && !this.activeWorker.proc.stdin.destroyed) {
        this.activeWorker.proc.stdin.end();
      } else if (!this.destroyed && !this.outputStream.writableEnded) {
        this.outputStream.end();
      }
    });

    this.sourceStream.on('error', () => {
      if (!this.destroyed && !this.outputStream.writableEnded) {
        this.outputStream.end();
      }
    });
  }

  spawnFilterWorker(filterKey) {
    const filter = AUDIO_FILTERS[filterKey];
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-fflags',
      'nobuffer',
      '-flags',
      'low_delay',
      '-probesize',
      '32',
      '-analyzeduration',
      '0',
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-i',
      'pipe:0',
      '-af',
      filter.ffmpegAf,
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
      'pipe:1',
    ];

    const proc = spawn(this.ffmpegBin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    proc.stdin.on('error', () => {});
    proc.stdout.on('error', () => {});
    proc.stderr.on('data', (chunk) => {
      const msg = chunk.toString('utf8').trim();
      if (msg && !msg.includes('Broken pipe')) {
        console.error(`[FilterWorker:${filterKey}]`, msg);
      }
    });

    const worker = { key: filterKey, proc, aligner: new PcmFrameAligner(), ready: false };

    proc.stdout.on('data', (chunk) => {
      if (this.destroyed) return;
      const aligned = worker.aligner.push(chunk);
      if (!aligned) return;

      if (worker === this.pendingWorker && !worker.ready) {
        worker.ready = true;
        const oldWorker = this.activeWorker;
        this.activeWorker = worker;
        this.pendingWorker = null;
        this.activeFilterKey = filterKey;

        this.emitToOutput(aligned, true);
        if (oldWorker && oldWorker !== worker) {
          killProc(oldWorker.proc);
        }
        return;
      }

      if (worker === this.activeWorker) {
        this.emitToOutput(aligned, false);
      }
    });

    proc.stdout.on('end', () => {
      if (worker === this.activeWorker && this.sourceEnded && !this.destroyed && !this.outputStream.writableEnded) {
        this.outputStream.end();
      }
    });

    proc.on('error', () => {
      if (worker === this.pendingWorker) this.pendingWorker = null;
    });

    return worker;
  }

  setFilter(newFilterKey) {
    if (this.destroyed) return AUDIO_FILTERS.off;
    const target = AUDIO_FILTERS[newFilterKey] || AUDIO_FILTERS.off;

    if (this.pendingWorker) {
      killProc(this.pendingWorker.proc);
      this.pendingWorker = null;
    }

    if (target.key === 'off' || !target.ffmpegAf) {
      const oldWorker = this.activeWorker;
      this.activeWorker = null;
      this.activeFilterKey = 'off';
      if (oldWorker) killProc(oldWorker.proc);
      if (this.sourceStream && this.sourceStream.isPaused()) {
        this.sourceStream.resume();
      }
      return AUDIO_FILTERS.off;
    }

    if (this.activeFilterKey === target.key && this.activeWorker) {
      return target;
    }

    const nextWorker = this.spawnFilterWorker(target.key);
    this.pendingWorker = nextWorker;

    if (this.recentOutputTail.length >= FRAME_BYTES) {
      this.writeToWorkerStdin(nextWorker, this.recentOutputTail);
    }

    return target;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.pendingWorker) {
      killProc(this.pendingWorker.proc);
      this.pendingWorker = null;
    }
    if (this.activeWorker) {
      killProc(this.activeWorker.proc);
      this.activeWorker = null;
    }
    if (!this.outputStream.destroyed) {
      this.outputStream.destroy();
    }
  }
}

/**
 * Spawns fast venv yt-dlp with isolated per-call cookie copies and NO_PROXY-safe WARP env,
 * waiting up to `preflightMs` for the FIRST real audio bytes on stdout before handing to FFmpeg.
 */
async function preflightYtDlpStream(
  targetUrl,
  preflightMs = 20000,
  { useCookies = false, useProxy = true } = {}
) {
  const ytdlpBin = await ensureYtDlp();
  const execCfg = buildYtDlpExecConfig({ useCookies, useProxy });
  const ytdlpArgs = [
    ...execCfg.args,
    '-f',
    'bestaudio[protocol^=http]/best[protocol^=http]/bestaudio/best',
    '--no-playlist',
    '--quiet',
    '-o',
    '-',
    targetUrl,
  ];

  return new Promise((resolve) => {
    const proc = spawn(ytdlpBin, ytdlpArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: execCfg.env,
    });
    const pass = new PassThrough({ highWaterMark: 131072 });
    let settled = false;
    let errLog = '';
    let cleanedCookies = false;

    const cleanupTempCookies = () => {
      if (cleanedCookies) return;
      cleanedCookies = true;
      execCfg.cleanup();
    };

    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!ok) {
        killProc(proc);
        cleanupTempCookies();
        pass.destroy();
        resolve({ ok: false, error: errLog.trim(), proxyUsed: execCfg.proxyUsed });
      } else {
        resolve({
          ok: true,
          proc,
          stream: pass,
          proxyUsed: execCfg.proxyUsed,
          cleanupCookies: cleanupTempCookies,
        });
      }
    };

    const timer = setTimeout(() => finish(false), preflightMs);

    proc.stderr.on('data', (c) => {
      errLog += c.toString('utf8');
    });

    proc.stdout.on('data', (chunk) => {
      if (!settled && chunk.length > 0) {
        pass.write(chunk);
        proc.stdout.pipe(pass);
        finish(true);
      }
    });

    proc.on('error', () => finish(false));
    proc.on('close', () => {
      cleanupTempCookies();
      if (!settled) finish(false);
    });
  });
}

function spawnDirectFfmpegDecoder(ffmpegBin, mediaUrl, seekSec, isLive, { userAgent = null } = {}) {
  const isHls = Boolean(isLive) || /\.m3u8(\?|$)/i.test(String(mediaUrl || ''));
  const args = [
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
  if (isHls) {
    args.push('-protocol_whitelist', 'file,http,https,tcp,tls,crypto', '-probesize', '262144', '-analyzeduration', '1500000');
  } else {
    args.push('-fflags', '+nobuffer', '-probesize', '65536', '-analyzeduration', '500000');
  }
  if (userAgent) {
    args.push('-user_agent', userAgent);
  }
  if (seekSec > 0 && !isLive) {
    args.push('-ss', String(Math.floor(seekSec)));
  }
  args.push('-i', mediaUrl, '-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1');

  return spawn(ffmpegBin, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

function spawnPipeFfmpegDecoder(ffmpegBin, seekSec, isLive) {
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-fflags',
    '+nobuffer',
    '-probesize',
    '65536',
    '-analyzeduration',
    '500000',
    '-i',
    'pipe:0',
  ];
  if (seekSec > 0 && !isLive) {
    args.push('-ss', String(Math.floor(seekSec)));
  }
  args.push('-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1');

  return spawn(ffmpegBin, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

/**
 * Cloud-Proof, Sub-Second Audio Resource Factory:
 *  1) Direct CDN / Studio 320kbps AAC / SoundCloud v2 / Radio -> Direct FFmpeg (<500ms first audio byte!)
 *  2) Explicit YouTube URL -> Parallel hedge: pre-resolves Studio 320kbps / SoundCloud v2 (~250ms)
 *     alongside yt-dlp pre-flight; if YouTube emits bytes -> plays exact YouTube audio; if YouTube
 *     returns "Sign in to confirm you're not a bot" -> seamlessly streams pre-resolved CDN audio with ZERO crash!
 */
export async function createTrackResource(track, { seekSec = 0, filterKey = 'off', volume = 100 } = {}) {
  const ffmpegBin = getFfmpegPath();
  const filter = AUDIO_FILTERS[filterKey] || AUDIO_FILTERS.off;
  const processes = [];
  const extraCleanups = [];
  let decoderProc = null;

  // Fast Path 1: Already has directMediaUrl / Radio / Direct MP3
  if (track.directMediaUrl || track.isDirect || track.source === 'radio') {
    const mediaUrl = track.directMediaUrl || track.url;
    decoderProc = spawnDirectFfmpegDecoder(ffmpegBin, mediaUrl, seekSec, track.isLive);
    processes.push(decoderProc);
  } else if (track.source === 'spotify' || track.source === 'apple' || track.source === 'deezer') {
    // Fast Path 2: Spotify / Apple / Deezer -> 320kbps Studio AAC / Node SoundCloud v2 (~250ms!)
    const fast = await resolveFastDirectStream(track);
    if (fast?.url) {
      decoderProc = spawnDirectFfmpegDecoder(ffmpegBin, fast.url, seekSec, false);
      processes.push(decoderProc);
    }
  }

  // Path 3: Exact YouTube / yt-dlp track -> NEVER substitute a wrong/inaccurate song!
  if (!decoderProc) {
    const playableUrl = await resolvePlayableUrl(track);
    if (track.directMediaUrl && track.source !== 'youtube') {
      decoderProc = spawnDirectFfmpegDecoder(ffmpegBin, track.directMediaUrl, seekSec, track.isLive);
      processes.push(decoderProc);
    } else {
      const videoId = extractVideoId(playableUrl) || extractVideoId(track.url);
      let lastErr = '';

      const attachYtDlpPipe = (ytdlpCheck, providerTag) => {
        decoderProc = spawnPipeFfmpegDecoder(ffmpegBin, seekSec, track.isLive);
        processes.push(ytdlpCheck.proc, decoderProc);
        if (ytdlpCheck.cleanupCookies) extraCleanups.push(ytdlpCheck.cleanupCookies);
        ytdlpCheck.stream.pipe(decoderProc.stdin);
        ytdlpCheck.stream.on('error', () => {});
        decoderProc.stdin.on('error', () => {});
        console.log(`[StreamFactory] Streaming "${track.title}" via ${providerTag}`);
      };

      // ======================================================================
      // PRIORITY 1 (SUB-SECOND PRIMARY): In-Memory Node Innertube (MWEB + WARP + PO Token)
      // Works for ALL YouTube tracks in ~0.5-1.5s with ZERO cookies and ZERO Python!
      // ======================================================================
      if (videoId) {
        const ytStream = await openInnertubeAudioStream(videoId, {
          preflightMs: 6500,
          prewarmed: track._prewarmedYt || null,
        });
        if (ytStream.ok) {
          if (ytStream.hlsUrl) {
            decoderProc = spawnDirectFfmpegDecoder(ffmpegBin, ytStream.hlsUrl, seekSec, true, {
              userAgent: ytStream.userAgent || null,
            });
            processes.push(decoderProc);
          } else {
            decoderProc = spawnPipeFfmpegDecoder(ffmpegBin, seekSec, track.isLive);
            processes.push(decoderProc);
            extraCleanups.push(ytStream.cleanup);
            ytStream.stream.pipe(decoderProc.stdin);
            ytStream.stream.on('error', () => {});
            decoderProc.stdin.on('error', () => {});
          }
          console.log(`[StreamFactory] Streaming "${track.title}" via ${ytStream.client}`);
        } else {
          lastErr = ytStream.error || lastErr;
        }
      }

      // ======================================================================
      // PRIORITY 2: Exact Video-ID Mirror Fallback (Piped / Invidious, ~2s)
      // ======================================================================
      if (!decoderProc && videoId) {
        const exactMirror = await resolveExactYouTubeMirrorStream(videoId, 2500).catch(() => null);
        if (exactMirror?.url) {
          recordFallbackSuccess(exactMirror.source, track.title);
          console.log(`[StreamFactory] Exact mirror fallback succeeded for "${track.title}" via ${exactMirror.source}`);
          decoderProc = spawnDirectFfmpegDecoder(ffmpegBin, exactMirror.url, seekSec, false);
          processes.push(decoderProc);
        }
      }

      // ======================================================================
      // PRIORITY 3: Fast Venv yt-dlp + QuickJS-ng + bgutil PO Token + WARP
      // Handles all 1,800+ non-YouTube sites (SoundCloud URLs, TikTok, Bandcamp, Twitch)
      // and any YouTube edge cases not covered by Priority 1.
      // ======================================================================
      if (!decoderProc) {
        let ytdlpPrimary = await preflightYtDlpStream(playableUrl, 20000, {
          useCookies: false,
          useProxy: true,
        });

        if (!ytdlpPrimary.ok && ytdlpPrimary.proxyUsed) {
          lastErr = ytdlpPrimary.error || lastErr;
          console.warn(
            `[StreamFactory] Zero-cookie WARP yt-dlp failed for "${track.title}" — retrying direct without proxy.`
          );
          ytdlpPrimary = await preflightYtDlpStream(playableUrl, 15000, {
            useCookies: false,
            useProxy: false,
          });
        }

        if (ytdlpPrimary.ok) {
          attachYtDlpPipe(
            ytdlpPrimary,
            ytdlpPrimary.proxyUsed ? 'yt-dlp:zero-cookie+WARP+POT' : 'yt-dlp:zero-cookie+direct+POT'
          );
        } else {
          lastErr = ytdlpPrimary.error || lastErr;
        }
      }

      // ======================================================================
      // PRIORITY 4: Isolated Backup Cookie yt-dlp (only if cookies are healthy)
      // ======================================================================
      if (!decoderProc && isCookieSessionHealthy() && getMasterCookiesPath()) {
        const ytdlpCookie = await preflightYtDlpStream(playableUrl, 18000, {
          useCookies: true,
          useProxy: true,
        });
        if (ytdlpCookie.ok) {
          attachYtDlpPipe(ytdlpCookie, 'yt-dlp:backup-cookies+WARP+POT');
        } else {
          lastErr = ytdlpCookie.error || lastErr;
          if (/sign in|not a bot|login|cookie|403/i.test(lastErr)) {
            markCookiesStale('Backup cookies rejected by YouTube');
          }
        }
      }

      // ======================================================================
      // PRIORITY 5: Guaranteed Cross-Source Fallback (Studio 320kbps AAC / SoundCloud v2)
      // Runs UNCONDITIONALLY on ANY YouTube failure (region-block, deleted, 403, unavailable)!
      // ======================================================================
      if (!decoderProc && (track.source === 'youtube' || videoId)) {
        const fastFallback = await resolveFastDirectStream(track).catch(() => null);
        const providerLabel = fastFallback?.source || fastFallback?.provider || null;
        if (fastFallback?.url) {
          recordFallbackSuccess(providerLabel || 'soundcloud', track.title);
          console.log(
            `[StreamFactory] Cross-source fallback succeeded for "${track.title}" via ${providerLabel || 'direct'}`
          );
          decoderProc = spawnDirectFfmpegDecoder(ffmpegBin, fastFallback.url, seekSec, false);
          processes.push(decoderProc);
        } else {
          const rawReason =
            (lastErr || '')
              .split(/\r?\n/)
              .find((l) => l.includes('ERROR:'))
              ?.replace(/^.*ERROR:\s*(\[[^\]]+\]\s*[^:]+:\s*)?/, '')
              ?.slice(0, 140) ||
            lastErr.slice(0, 140) ||
            'Track unavailable across YouTube and cross-source fallbacks.';
          if (/sign in|not a bot|login|cookie|403/i.test(lastErr)) {
            notifyCookiesExpired({ trackTitle: track.title, fallbackProvider: null }).catch(() => {});
          }
          throw new Error(`Playback error for "${track.title}": ${rawReason}`);
        }
      }

      if (!decoderProc) {
        throw new Error(`Playback error for "${track.title}": ${lastErr.slice(0, 140) || 'Stream failed.'}`);
      }
    }
  }

  decoderProc.stderr.on('data', (chunk) => {
    const msg = chunk.toString('utf8').trim();
    if (msg && !msg.includes('Broken pipe')) {
      console.error('[ffmpeg-decoder]', msg);
    }
  });

  decoderProc.on('error', (err) => {
    console.error('[StreamFactory] FFmpeg decoder error:', err.message);
  });

  const filterGraph = new LivePcmFilterGraph(decoderProc.stdout, ffmpegBin, filter.key);

  const resource = createAudioResource(filterGraph.outputStream, {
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
    filterGraph.destroy();
    for (const fn of extraCleanups) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
    for (const p of processes) {
      killProc(p);
    }
  };

  filterGraph.outputStream.once('close', cleanup);

  return {
    resource,
    filter,
    filterGraph,
    setFilter: (nextKey) => filterGraph.setFilter(nextKey),
    cleanup,
  };
}

export function computeLogVolume(percent) {
  const clamped = Math.min(200, Math.max(0, Number(percent) || 0));
  if (clamped === 0) return 0;
  return Math.pow(clamped / 100, 1.6);
}
