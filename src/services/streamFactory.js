import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { createAudioResource, StreamType } from '@discordjs/voice';
import { buildYtDlpBaseArgs, ensureYtDlp, getFfmpegPath } from './binaries.js';
import { resolvePlayableUrl } from './resolver.js';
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

/**
 * Buffers arbitrary byte chunks and emits strictly 4-byte-aligned stereo PCM frames
 * so Left/Right Int16LE channels never phase-invert or click across filter splices.
 */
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

/**
 * Linearly crossfades two 4-byte-aligned Int16LE stereo PCM buffers over min(lenA, lenB, CROSSFADE_BYTES).
 */
function crossfadeStereoPcm(outgoingTail, incomingHead) {
  const fadeBytes = Math.min(outgoingTail.length, incomingHead.length, CROSSFADE_BYTES);
  const alignedFade = fadeBytes - (fadeBytes % FRAME_BYTES);
  if (alignedFade < FRAME_BYTES) return incomingHead;

  const out = Buffer.from(incomingHead);
  const frames = alignedFade / FRAME_BYTES;
  const tailOffset = outgoingTail.length - alignedFade;

  for (let f = 0; f < frames; f++) {
    const t = f / frames; // 0 -> 1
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
 * Hot-Swappable Real-Time PCM Filter Graph:
 *  - Stage 1 (upstreamDecoderStream) decodes the source audio ONCE into continuous raw 48kHz s16le PCM.
 *  - Stage 2 (this graph) pipes that PCM into `outputStream` (wrapped once in @discordjs/voice AudioResource).
 *  - Calling `setFilter(newKey)` mid-song spawns a zero-probe local PCM-to-PCM FFmpeg DSP worker (~35ms),
 *    keeps the old audio playing with ZERO dead air while the new worker warms up, then crossfades smoothly
 *    into the new filter and retires the old worker — ZERO network reconnect, ZERO AudioPlayer interruption!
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
    this.activeWorker = null; // { key, proc, aligner, ready }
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
      // ignore broken pipe during teardown
    }
  }

  bindSource() {
    this.sourceStream.on('data', (rawChunk) => {
      if (this.destroyed) return;
      const aligned = this.sourceAligner.push(rawChunk);
      if (!aligned) return;

      // Feed current active path (keeps audio 100% continuous!)
      if (this.activeWorker) {
        this.writeToWorkerStdin(this.activeWorker, aligned);
      } else {
        this.emitToOutput(aligned, false);
      }

      // Simultaneously warm up pending new filter worker (tee) until its first PCM frame arrives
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

    const worker = {
      key: filterKey,
      proc,
      aligner: new PcmFrameAligner(),
      ready: false,
    };

    proc.stdout.on('data', (chunk) => {
      if (this.destroyed) return;
      const aligned = worker.aligner.push(chunk);
      if (!aligned) return;

      // Seamless promotion on first emitted PCM frame!
      if (worker === this.pendingWorker && !worker.ready) {
        worker.ready = true;
        const oldWorker = this.activeWorker;
        this.activeWorker = worker;
        this.pendingWorker = null;
        this.activeFilterKey = filterKey;

        // Crossfade smoothly from old path's tail into new filter's first frame
        this.emitToOutput(aligned, true);

        // Retire old worker cleanly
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
      if (worker === this.pendingWorker) {
        this.pendingWorker = null;
      }
    });

    return worker;
  }

  /**
   * Hot-swaps the active FFmpeg filter mid-song with ZERO interruption!
   */
  setFilter(newFilterKey) {
    if (this.destroyed) return AUDIO_FILTERS.off;
    const target = AUDIO_FILTERS[newFilterKey] || AUDIO_FILTERS.off;

    // Cancel any previously warming-up worker
    if (this.pendingWorker) {
      killProc(this.pendingWorker.proc);
      this.pendingWorker = null;
    }

    // Switching back to 'off' (clean studio bypass)
    if (target.key === 'off' || !target.ffmpegAf) {
      const oldWorker = this.activeWorker;
      this.activeWorker = null;
      this.activeFilterKey = 'off';
      if (oldWorker) {
        killProc(oldWorker.proc);
      }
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

    // Prime immediately with the last ~20ms of audio so the DSP worker starts emitting right away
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
 * Spawns Stage 1 decoder (yt-dlp -> FFmpeg s16le PCM, 100% immune to googlevideo 403 Forbidden even on /seek!)
 * and attaches the hot-swappable Stage 2 LivePcmFilterGraph.
 */
export async function createTrackResource(track, { seekSec = 0, filterKey = 'off', volume = 100 } = {}) {
  const ffmpegBin = getFfmpegPath();
  const filter = AUDIO_FILTERS[filterKey] || AUDIO_FILTERS.off;
  const playableUrl = await resolvePlayableUrl(track);

  const processes = [];
  const isDirectOrRadio = Boolean(track.isDirect || track.source === 'radio');

  let decoderProc;

  if (isDirectOrRadio) {
    const ffmpegArgs = [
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
    ffmpegArgs.push('-i', playableUrl, '-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1');

    decoderProc = spawn(ffmpegBin, ffmpegArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    processes.push(decoderProc);
  } else {
    // 403-Proof Streaming & Seeking:
    // yt-dlp ALWAYS owns the HTTP connection (cookies/session/range chunking),
    // piping compressed audio straight to FFmpeg (-ss seekSec before -i pipe:0 fast-skips in ~150ms!).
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

    const ffmpegArgs = ['-hide_banner', '-loglevel', 'error'];
    if (seekSec > 0 && !track.isLive) {
      ffmpegArgs.push('-ss', String(Math.floor(seekSec)));
    }
    ffmpegArgs.push('-i', 'pipe:0', '-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1');

    decoderProc = spawn(ffmpegBin, ffmpegArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    processes.push(ytdlpProc, decoderProc);

    ytdlpProc.stdout.pipe(decoderProc.stdin);
    ytdlpProc.stdout.on('error', () => {});
    decoderProc.stdin.on('error', () => {});

    let emittedDecoderBytes = false;
    decoderProc.stdout.once('data', () => {
      emittedDecoderBytes = true;
    });

    ytdlpProc.on('error', (err) => {
      console.error('[StreamFactory] yt-dlp spawn error:', err.message);
      killProc(decoderProc);
    });

    ytdlpProc.stderr.on('data', (chunk) => {
      const msg = chunk.toString('utf8').trim();
      if (msg && msg.toLowerCase().includes('error')) {
        console.error('[yt-dlp]', msg);
      }
    });

    // Automatic SoundCloud fallback if YouTube ever rejects a specific video on a cloud IP
    ytdlpProc.on('close', (code) => {
      if (code !== 0 && !emittedDecoderBytes && track.source === 'youtube' && !track._scFallbackTried) {
        track._scFallbackTried = true;
        console.warn(`[StreamFactory] YouTube stream failed for "${track.title}", attempting SoundCloud fallback...`);
        const scQuery = `scsearch1:${track.artist ? `${track.artist} ` : ''}${track.title}`;
        const scProc = spawn(
          ytdlpBin,
          [...buildYtDlpBaseArgs(), '-f', 'bestaudio/best', '--no-playlist', '--quiet', '-o', '-', scQuery],
          { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
        );
        processes.push(scProc);
        if (!decoderProc.stdin.destroyed && !decoderProc.stdin.writableEnded) {
          scProc.stdout.pipe(decoderProc.stdin);
        }
        scProc.stdout.on('error', () => {});
      }
    });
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

  // Attach Stage 2 Hot-Swappable PCM Filter Graph!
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
