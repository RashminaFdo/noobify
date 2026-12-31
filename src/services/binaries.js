import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import ffmpegStatic from 'ffmpeg-static';
import { getActiveProxyUrl, isCookieSessionHealthy, POT_BASE_URL } from './cookieKeeper.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_DIR = path.resolve(__dirname, '../../bin');

let cachedYtDlpPath = null;
let ensureYtDlpPromise = null;

export function getFfmpegPath() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  // Prefer dynamically linked system ffmpeg on Linux — ffmpeg-static can SIGSEGV on HTTPS DNS (Ubuntu 24.04 glibc)
  if (process.platform !== 'win32' && fs.existsSync('/usr/bin/ffmpeg')) {
    return '/usr/bin/ffmpeg';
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
 * Resolves the fastest yt-dlp binary available:
 *  1) process.env.YTDLP_PATH
 *  2) /opt/noobify-ytdlp/bin/yt-dlp (pre-unpacked Python venv: ~0.3s startup vs 12.9s PyInstaller unpack!)
 *  3) /usr/local/bin/yt-dlp
 *  4) ./bin/yt-dlp
 *  5) system PATH / auto-download
 */
export async function ensureYtDlp() {
  if (cachedYtDlpPath && fs.existsSync(cachedYtDlpPath)) {
    return cachedYtDlpPath;
  }
  if (ensureYtDlpPromise) {
    return ensureYtDlpPromise;
  }

  ensureYtDlpPromise = (async () => {
    if (process.env.YTDLP_PATH && fs.existsSync(process.env.YTDLP_PATH)) {
      cachedYtDlpPath = process.env.YTDLP_PATH;
      return cachedYtDlpPath;
    }

    if (process.platform !== 'win32' && fs.existsSync('/opt/noobify-ytdlp/bin/yt-dlp')) {
      cachedYtDlpPath = '/opt/noobify-ytdlp/bin/yt-dlp';
      return cachedYtDlpPath;
    }

    if (process.platform !== 'win32' && fs.existsSync('/usr/local/bin/yt-dlp')) {
      cachedYtDlpPath = '/usr/local/bin/yt-dlp';
      return cachedYtDlpPath;
    }

    const asset = getYtDlpDownloadAsset();
    const localPath = path.join(BIN_DIR, asset.fileName);
    if (fs.existsSync(localPath) && (await canExecuteBinary(localPath))) {
      cachedYtDlpPath = localPath;
      return cachedYtDlpPath;
    }

    if (await canExecuteBinary('yt-dlp')) {
      cachedYtDlpPath = 'yt-dlp';
      return cachedYtDlpPath;
    }

    console.log(`[Noobify] Downloading standalone yt-dlp binary (${asset.fileName})...`);
    await fsp.mkdir(BIN_DIR, { recursive: true });
    const tmpPath = `${localPath}.tmp`;

    const res = await fetch(asset.url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Noobify/1.2.0 (https://github.com/RashminaFdo/noobify)' },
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

export function getMasterCookiesPath() {
  if (process.env.YTDLP_COOKIES_PATH) {
    return fs.existsSync(process.env.YTDLP_COOKIES_PATH) ? process.env.YTDLP_COOKIES_PATH : null;
  }
  const defaultCookies = path.resolve(__dirname, '../../cookies.txt');
  return fs.existsSync(defaultCookies) ? defaultCookies : null;
}

/**
 * Creates a unique per-invocation 0600 temp copy of cookies.txt so yt-dlp
 * NEVER mutates master cookies.txt AND concurrent calls NEVER race on the same temp file.
 */
export function createIsolatedCookiesCopy() {
  const master = getMasterCookiesPath();
  if (!master) return { path: null, cleanup: () => {} };
  const tmpCopy = path.join(
    os.tmpdir(),
    `noobify-ytdlp-ck-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`
  );
  try {
    const raw = fs.readFileSync(master, 'utf8');
    fs.writeFileSync(tmpCopy, raw, { encoding: 'utf8', mode: 0o600 });
    return {
      path: tmpCopy,
      cleanup: () => {
        try {
          if (fs.existsSync(tmpCopy)) fs.unlinkSync(tmpCopy);
        } catch {
          // ignore
        }
      },
    };
  } catch {
    return { path: null, cleanup: () => {} };
  }
}

// Backwards-compatible alias
export function getYtDlpCookiesPath() {
  return createIsolatedCookiesCopy().path;
}

/**
 * Builds yt-dlp args + child env cleanly:
 * - Prefers native QuickJS-ng (/usr/local/bin/qjs) for sub-second JS challenge solving on 1-vCPU VMs,
 *   with Node.js as automatic fallback.
 * - Uses mweb + local bgutil HTTP PO Token sidecar (127.0.0.1:4416, which explicitly bypasses proxy via proxies={'all': None}).
 * - Passes --proxy for consistent SOCKS5 WARP routing while keeping NO_PROXY=127.0.0.1,localhost,::1 in env.
 * - Isolates backup cookies into a unique per-call temp file cleaned up on exit.
 */
export function buildYtDlpExecConfig({ useCookies = false, useProxy = true } = {}) {
  const args = [];
  if (process.platform !== 'win32' && fs.existsSync('/usr/local/bin/qjs')) {
    // Pass ONLY quickjs-ng when present; yt-dlp prioritizes node over quickjs if both are enabled
    args.push('--no-js-runtimes', '--js-runtimes', 'quickjs:/usr/local/bin/qjs');
  } else {
    args.push('--js-runtimes', `node:${process.execPath}`);
  }
  args.push(
    '--extractor-args',
    `youtubepot-bgutilhttp:base_url=${POT_BASE_URL}`,
    '--extractor-args',
    'youtube:player_client=mweb',
    '--no-warnings',
    '--no-check-certificates',
    '--geo-bypass'
  );

  const env = {
    ...process.env,
    NO_PROXY: '127.0.0.1,localhost,::1',
    no_proxy: '127.0.0.1,localhost,::1',
  };
  delete env.HTTPS_PROXY;
  delete env.HTTP_PROXY;
  delete env.ALL_PROXY;
  delete env.https_proxy;
  delete env.http_proxy;
  delete env.all_proxy;

  const proxyUrl = useProxy ? getActiveProxyUrl() : null;
  if (proxyUrl) {
    args.push('--proxy', proxyUrl);
  }

  let cleanup = () => {};
  if (useCookies && isCookieSessionHealthy()) {
    const iso = createIsolatedCookiesCopy();
    if (iso.path) {
      args.push('--cookies', iso.path);
      cleanup = iso.cleanup;
    }
  }

  return { args, env, proxyUsed: Boolean(proxyUrl), cleanup };
}

export function buildYtDlpBaseArgs(opts = {}) {
  return buildYtDlpExecConfig(opts).args;
}

function runYtDlpJsonOnce(exe, extraArgs, timeoutMs, execOpts) {
  const { args: baseArgs, env, cleanup } = buildYtDlpExecConfig(execOpts);
  const args = [...baseArgs, ...extraArgs];

  return new Promise((resolve, reject) => {
    const proc = spawn(exe, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env,
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      if (err) reject(err);
      else resolve(val);
    };

    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      finish(new Error(`yt-dlp timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    proc.stderr.on('data', (chunk) => stderrChunks.push(chunk));
    proc.on('error', (err) => finish(err));

    proc.on('close', (code) => {
      const out = Buffer.concat(stdoutChunks).toString('utf8').trim();
      const err = Buffer.concat(stderrChunks).toString('utf8').trim();
      if (code !== 0 && !out) {
        return finish(new Error(err || `yt-dlp exited with code ${code}`));
      }
      try {
        return finish(null, JSON.parse(out));
      } catch (parseErr) {
        const lines = out
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.startsWith('{'));
        if (lines.length > 0) {
          try {
            const parsed = lines.map((l) => JSON.parse(l));
            return finish(null, parsed.length === 1 ? parsed[0] : { _type: 'playlist', entries: parsed });
          } catch {
            // fall through
          }
        }
        return finish(new Error(`Failed to parse yt-dlp JSON: ${parseErr.message} (${err.slice(0, 200)})`));
      }
    });
  });
}

/**
 * Executes yt-dlp JSON extraction zero-cookie via WARP, with automatic proxy-less retry if WARP drops.
 */
export async function runYtDlpJson(extraArgs, timeoutMs = 45000) {
  const exe = await ensureYtDlp();
  try {
    return await runYtDlpJsonOnce(exe, extraArgs, timeoutMs, { useCookies: false, useProxy: true });
  } catch (err) {
    if (/socks|proxy|errno 111|connection refused|eoferror/i.test(err?.message || '')) {
      return await runYtDlpJsonOnce(exe, extraArgs, timeoutMs, { useCookies: false, useProxy: false });
    }
    throw err;
  }
}

export async function runYtDlpText(extraArgs, timeoutMs = 30000) {
  const exe = await ensureYtDlp();
  const { args: baseArgs, env, cleanup } = buildYtDlpExecConfig({ useCookies: false, useProxy: true });
  try {
    const { stdout } = await execFileAsync(exe, [...baseArgs, ...extraArgs], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024 * 4,
      windowsHide: true,
      env,
    });
    return stdout.trim();
  } finally {
    cleanup();
  }
}
