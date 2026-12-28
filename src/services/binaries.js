import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import ffmpegStatic from 'ffmpeg-static';
import { getActiveProxyUrl, isCookieSessionHealthy } from './cookieKeeper.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_DIR = path.resolve(__dirname, '../../bin');

let cachedYtDlpPath = null;
let ensureYtDlpPromise = null;

/**
 * Resolves a working FFmpeg binary path:
 * 1) process.env.FFMPEG_PATH
 * 2) ffmpeg-static bundled binary
 * 3) System 'ffmpeg' on PATH
 */
export function getFfmpegPath() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  if (ffmpegStatic && fs.existsSync(ffmpegStatic)) {
    return ffmpegStatic;
  }
  return 'ffmpeg';
}

function getYtDlpDownloadAsset() {
  if (process.platform === 'win32') {
    return {
      fileName: 'yt-dlp.exe',
      url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
    };
  }
  if (process.platform === 'darwin') {
    return {
      fileName: 'yt-dlp',
      url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos',
    };
  }
  if (process.arch === 'arm64') {
    return {
      fileName: 'yt-dlp',
      url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64',
    };
  }
  return {
    fileName: 'yt-dlp',
    url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux',
  };
}

async function canExecuteBinary(binPath, args = ['--version']) {
  try {
    const { stdout } = await execFileAsync(binPath, args, { timeout: 10000 });
    return Boolean(stdout && stdout.trim());
  } catch {
    return false;
  }
}

/**
 * Ensures yt-dlp is available locally. If not installed globally,
 * downloads the official standalone yt-dlp release into ./bin/ automatically.
 */
export async function ensureYtDlp() {
  if (cachedYtDlpPath && fs.existsSync(cachedYtDlpPath)) {
    return cachedYtDlpPath;
  }
  if (ensureYtDlpPromise) {
    return ensureYtDlpPromise;
  }

  ensureYtDlpPromise = (async () => {
    // 1. Explicit env override
    if (process.env.YTDLP_PATH && fs.existsSync(process.env.YTDLP_PATH)) {
      cachedYtDlpPath = process.env.YTDLP_PATH;
      return cachedYtDlpPath;
    }

    // 1b. Linux system yt-dlp fast-path (avoids slow PyInstaller unpack on 1-vCPU VMs)
    if (process.platform !== 'win32' && fs.existsSync('/usr/local/bin/yt-dlp')) {
      cachedYtDlpPath = '/usr/local/bin/yt-dlp';
      return cachedYtDlpPath;
    }

    // 2. Local cached binary in ./bin
    const asset = getYtDlpDownloadAsset();
    const localPath = path.join(BIN_DIR, asset.fileName);
    if (fs.existsSync(localPath) && (await canExecuteBinary(localPath))) {
      cachedYtDlpPath = localPath;
      return cachedYtDlpPath;
    }

    // 3. System yt-dlp on PATH
    if (await canExecuteBinary('yt-dlp')) {
      cachedYtDlpPath = 'yt-dlp';
      return cachedYtDlpPath;
    }

    // 4. Auto-download official standalone yt-dlp binary
    console.log(`[Noobify] Downloading standalone yt-dlp binary (${asset.fileName})...`);
    await fsp.mkdir(BIN_DIR, { recursive: true });
    const tmpPath = `${localPath}.tmp`;

    const res = await fetch(asset.url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Noobify/1.0.0 (https://github.com/RashminaFdo/noobify)' },
    });
    if (!res.ok) {
      throw new Error(`Failed to download yt-dlp (${res.status} ${res.statusText})`);
    }

    const arrayBuffer = await res.arrayBuffer();
    await fsp.writeFile(tmpPath, Buffer.from(arrayBuffer));
    if (process.platform !== 'win32') {
      await fsp.chmod(tmpPath, 0o755);
    }
    await fsp.rename(tmpPath, localPath);

    const version = await getYtDlpVersion(localPath);
    console.log(`[Noobify] yt-dlp ready: v${version} (${localPath})`);
    cachedYtDlpPath = localPath;
    return cachedYtDlpPath;
  })();

  try {
    return await ensureYtDlpPromise;
  } finally {
    ensureYtDlpPromise = null;
  }
}

export async function getYtDlpVersion(binPath) {
  const exe = binPath || (await ensureYtDlp());
  const { stdout } = await execFileAsync(exe, ['--version'], { timeout: 10000 });
  return stdout.trim();
}

/**
 * Common 2026 yt-dlp base arguments.
 * Critically passes `--js-runtimes node:<execPath>` so YouTube EJS signature challenges
 * always resolve cleanly using our Node 24 runtime without needing Deno.
 */
/**
 * Returns the master Netscape cookies.txt path on disk (read-only source).
 */
export function getMasterCookiesPath() {
  if (process.env.YTDLP_COOKIES_PATH && fs.existsSync(process.env.YTDLP_COOKIES_PATH)) {
    return process.env.YTDLP_COOKIES_PATH;
  }
  const defaultCookies = path.resolve(__dirname, '../../cookies.txt');
  if (fs.existsSync(defaultCookies)) {
    return defaultCookies;
  }
  return null;
}

/**
 * Returns a disposable temp copy of cookies.txt for yt-dlp so yt-dlp's exit-time
 * cookie jar rewrite NEVER overwrites or strips the master cookies.txt file!
 */
export function getYtDlpCookiesPath() {
  const master = getMasterCookiesPath();
  if (!master) return null;
  try {
    const tmpCopy = path.join(os.tmpdir(), 'noobify-ytdlp-cookies.txt');
    fs.copyFileSync(master, tmpCopy);
    return tmpCopy;
  } catch {
    return master;
  }
}

export function buildYtDlpBaseArgs({ useCookies = true } = {}) {
  const args = [
    '--js-runtimes',
    `node:${process.execPath}`,
    '--no-warnings',
    '--no-check-certificates',
    '--geo-bypass',
  ];
  const proxyUrl = getActiveProxyUrl();
  if (proxyUrl) {
    args.push('--proxy', proxyUrl);
  }
  if (useCookies && isCookieSessionHealthy()) {
    const cookiesPath = getYtDlpCookiesPath();
    if (cookiesPath) {
      args.push('--cookies', cookiesPath);
    }
  }
  return args;
}

/**
 * Executes yt-dlp and parses its JSON output.
 */
export async function runYtDlpJson(extraArgs, timeoutMs = 45000) {
  const exe = await ensureYtDlp();
  const args = [...buildYtDlpBaseArgs(), ...extraArgs];

  return new Promise((resolve, reject) => {
    const proc = spawn(exe, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        reject(new Error(`yt-dlp timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    proc.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    proc.stderr.on('data', (chunk) => stderrChunks.push(chunk));

    proc.on('error', (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    proc.on('close', (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      const out = Buffer.concat(stdoutChunks).toString('utf8').trim();
      const err = Buffer.concat(stderrChunks).toString('utf8').trim();
      if (code !== 0 && !out) {
        reject(new Error(err || `yt-dlp exited with code ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(out));
      } catch (parseErr) {
        // Sometimes yt-dlp outputs newline-delimited JSON objects
        const lines = out
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.startsWith('{'));
        if (lines.length > 0) {
          try {
            const parsed = lines.map((l) => JSON.parse(l));
            resolve(parsed.length === 1 ? parsed[0] : { _type: 'playlist', entries: parsed });
            return;
          } catch {
            // fall through
          }
        }
        reject(new Error(`Failed to parse yt-dlp JSON: ${parseErr.message} (${err.slice(0, 200)})`));
      }
    });
  });
}

/**
 * Executes yt-dlp and returns plain stdout (e.g., `-g` for direct media URL).
 */
export async function runYtDlpText(extraArgs, timeoutMs = 30000) {
  const exe = await ensureYtDlp();
  const args = [...buildYtDlpBaseArgs(), ...extraArgs];
  const { stdout } = await execFileAsync(exe, args, {
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024 * 4,
    windowsHide: true,
  });
  return stdout.trim();
}
