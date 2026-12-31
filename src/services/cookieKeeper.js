import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const WARP_HOST = '127.0.0.1';
const WARP_PORT = Number(process.env.WARP_PROXY_PORT || 40000);
const WARP_PROXY_URL = process.env.YTDLP_PROXY || `socks5h://${WARP_HOST}:${WARP_PORT}`;
const POT_HOST = '127.0.0.1';
const POT_PORT = Number(process.env.POT_SERVER_PORT || 4416);
export const POT_BASE_URL = process.env.POT_BASE_URL || `http://${POT_HOST}:${POT_PORT}`;

const KEEPER_INTERVAL_MS = 15 * 60 * 1000;
const MAX_CONSECUTIVE_FAILURES = 3;
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CRITICAL_AUTH_KEYS = new Set([
  'SAPISID',
  '__Secure-1PAPISID',
  '__Secure-3PAPISID',
  '__Secure-1PSID',
  '__Secure-3PSID',
  'LOGIN_INFO',
]);

const ROTATABLE_KEYS = new Set([
  '__Secure-1PSIDTS',
  '__Secure-3PSIDTS',
  '__Secure-1PSIDRTS',
  '__Secure-3PSIDRTS',
  'SIDCC',
  '__Secure-1PSIDCC',
  '__Secure-3PSIDCC',
  'VISITOR_INFO1_LIVE',
  'VISITOR_PRIVACY_METADATA',
  '__Secure-ROLLOUT_TOKEN',
  '__Secure-YNID',
  'GPS',
  'PREF',
  'YSC',
]);

let warpReady = false;
let warpCheckedAt = 0;
let poTokenReady = false;
let poTokenCheckedAt = 0;
let lastPotWarmupAt = 0;
let potWarmupInFlight = false;

let cookieSessionHealthy = false;
let cookieCircuitOpen = false;
let consecutiveFailures = 0;
let circuitReason = null;
let lastKnownCookiesMtimeMs = 0;
let lastRotationAt = 0;
let keeperTimer = null;
let rotationRunning = false;

// Fallback & playback telemetry
let activeFallbackCount = 0;
let lastFallbackProvider = null;
let lastFallbackTrack = null;
let lastFallbackAt = 0;

/**
 * Performs a real SOCKS5 greeting handshake (0x05 0x01 0x00 -> expects 0x05 0x00)
 * against Cloudflare WARP on 127.0.0.1:40000. Prevents warp-svc UnexpectedEof log spam
 * and guarantees the proxy is actually accepting SOCKS5 traffic.
 */
export function probeWarpProxy(timeoutMs = 1000) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: WARP_HOST, port: WARP_PORT });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      warpReady = ok;
      warpCheckedAt = Date.now();
      try {
        sock.end();
        sock.destroy();
      } catch {
        // ignore
      }
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once('connect', () => {
      try {
        sock.write(Buffer.from([0x05, 0x01, 0x00]));
      } catch {
        finish(false);
      }
    });
    sock.once('data', (chunk) => {
      finish(Boolean(chunk && chunk.length >= 2 && chunk[0] === 0x05 && chunk[1] === 0x00));
    });
    sock.once('error', () => finish(false));
    sock.once('end', () => finish(false));
  });
}

/**
 * Checks whether the local bgutil PO Token HTTP sidecar (127.0.0.1:4416) is alive,
 * and keeps its 12-hour BotGuard IntegrityToken minter warm in the background every 3 hours.
 */
export async function probePoTokenSidecar(timeoutMs = 1500) {
  try {
    const res = await fetch(`${POT_BASE_URL}/ping`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    poTokenReady = res.ok;
  } catch {
    poTokenReady = false;
  }
  poTokenCheckedAt = Date.now();

  if (poTokenReady && !potWarmupInFlight && Date.now() - lastPotWarmupAt > 3 * 60 * 60 * 1000) {
    potWarmupInFlight = true;
    fetch(`${POT_BASE_URL}/get_pot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content_binding: 'noobify_keepwarm',
        disable_tls_verification: true,
        proxy: warpReady ? WARP_PROXY_URL : '',
      }),
      signal: AbortSignal.timeout(45000),
    })
      .then((r) => {
        if (r.ok) lastPotWarmupAt = Date.now();
      })
      .catch(() => {})
      .finally(() => {
        potWarmupInFlight = false;
      });
  }

  return poTokenReady;
}

export function getActiveProxyUrl() {
  if (process.env.YTDLP_PROXY) return process.env.YTDLP_PROXY;
  if (Date.now() - warpCheckedAt > 30_000) {
    probeWarpProxy().catch(() => {});
  }
  return warpReady ? WARP_PROXY_URL : null;
}

export function isPoTokenSidecarHealthy() {
  if (Date.now() - poTokenCheckedAt > 30_000) {
    probePoTokenSidecar().catch(() => {});
  }
  return poTokenReady;
}

export function isCookieSessionHealthy() {
  return cookieSessionHealthy && !cookieCircuitOpen;
}

export function isCookieCircuitOpen() {
  return cookieCircuitOpen;
}

export function markCookiesFresh() {
  cookieSessionHealthy = true;
  cookieCircuitOpen = false;
  consecutiveFailures = 0;
  circuitReason = null;
}

export function markCookiesStale(reason = 'YouTube rejected cookies (LOGIN_REQUIRED / 403)') {
  cookieSessionHealthy = false;
  cookieCircuitOpen = true;
  consecutiveFailures = Math.max(consecutiveFailures + 1, MAX_CONSECUTIVE_FAILURES);
  circuitReason = reason;
}

export function recordFallbackSuccess(provider, trackTitle = '') {
  activeFallbackCount += 1;
  lastFallbackProvider = provider || 'cross-source';
  lastFallbackTrack = trackTitle || null;
  lastFallbackAt = Date.now();
}

export function getFallbackStats() {
  return {
    activeFallbackCount,
    lastFallbackProvider,
    lastFallbackTrack,
    lastFallbackAt: lastFallbackAt ? new Date(lastFallbackAt).toISOString() : null,
  };
}

export function getCookieKeeperStatus() {
  return {
    warpProxyActive: warpReady,
    warpProxyUrl: warpReady ? WARP_PROXY_URL : null,
    poTokenSidecarActive: poTokenReady,
    poTokenUrl: POT_BASE_URL,
    cookieSessionHealthy: isCookieSessionHealthy(),
    cookieCircuitOpen,
    consecutiveFailures,
    circuitReason,
    lastRotationAt: lastRotationAt ? new Date(lastRotationAt).toISOString() : null,
    ...getFallbackStats(),
  };
}

function parseNetscapeLines(rawText) {
  const rows = [];
  for (const line of String(rawText || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const isHttpOnly = trimmed.startsWith('#HttpOnly_');
    const clean = isHttpOnly ? trimmed.slice('#HttpOnly_'.length) : trimmed;
    if (clean.startsWith('#')) continue;
    const cols = clean.split('\t');
    if (cols.length < 7) continue;
    rows.push({
      httpOnly: isHttpOnly,
      domain: cols[0],
      includeSub: cols[1],
      path: cols[2],
      secure: cols[3],
      expiry: cols[4],
      name: cols[5],
      value: cols[6],
    });
  }
  return rows;
}

function serializeNetscape(rows) {
  const header = [
    '# Netscape HTTP Cookie File',
    '# Auto-maintained by Noobify 24/7 Cookie Keeper (0600 protected)',
    '',
  ];
  const body = rows.map(
    (r) =>
      `${r.httpOnly ? '#HttpOnly_' : ''}${r.domain}\t${r.includeSub}\t${r.path}\t${r.secure}\t${r.expiry}\t${r.name}\t${r.value}`
  );
  return `${header.join('\n')}${body.join('\n')}\n`;
}

/**
 * Safe, circuit-breaker-protected cookie rotation heartbeat.
 * - Immediately trips circuit breaker on missing auth keys, LOGIN_REQUIRED, or 3 consecutive failures.
 * - Never spams YouTube with dead cookies while circuit is open; auto-resets if cookies.txt mtime changes.
 * - Always keeps cookies.txt strictly 0600.
 */
export async function runCookieRotationHeartbeat(masterCookiesPath) {
  if (rotationRunning) return false;
  if (!masterCookiesPath || !fs.existsSync(masterCookiesPath)) {
    cookieSessionHealthy = false;
    cookieCircuitOpen = true;
    circuitReason = 'cookies.txt absent (running pure zero-cookie mode)';
    return false;
  }

  let stat;
  try {
    stat = fs.statSync(masterCookiesPath);
    if ((stat.mode & 0o777) !== 0o600) {
      fs.chmodSync(masterCookiesPath, 0o600);
    }
  } catch {
    return false;
  }

  // Auto-reset circuit breaker if a fresh cookies.txt was written on disk
  if (cookieCircuitOpen) {
    if (stat.mtimeMs !== lastKnownCookiesMtimeMs) {
      markCookiesFresh();
    } else {
      // Circuit is open and file hasn't changed -> skip hammering YouTube!
      return false;
    }
  }
  lastKnownCookiesMtimeMs = stat.mtimeMs;

  rotationRunning = true;
  const nonce = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const tmpIn = path.join(os.tmpdir(), `noobify-ck-in-${nonce}.txt`);
  const tmpOut = path.join(os.tmpdir(), `noobify-ck-out-${nonce}.txt`);

  try {
    await Promise.all([probeWarpProxy(), probePoTokenSidecar()]);
    const raw = fs.readFileSync(masterCookiesPath, 'utf8');
    const existingRows = parseNetscapeLines(raw);
    const hasCritical = existingRows.some(
      (r) => CRITICAL_AUTH_KEYS.has(r.name) && r.value && r.value !== 'EXPIRED'
    );
    if (!hasCritical) {
      markCookiesStale('Missing critical Google auth cookies');
      console.warn('[CookieKeeper] Circuit OPEN: cookies.txt missing auth keys — bypassing dead cookies.');
      return false;
    }

    fs.writeFileSync(tmpIn, raw, { mode: 0o600 });

    const proxyArgs = warpReady ? ['--socks5-hostname', `${WARP_HOST}:${WARP_PORT}`] : [];
    const { stdout: homeHtml } = await execFileAsync(
      'curl',
      [
        '-sS',
        '-L',
        '--max-time',
        '14',
        ...proxyArgs,
        '-A',
        CHROME_UA,
        '-b',
        tmpIn,
        '-c',
        tmpOut,
        'https://www.youtube.com/?hl=en',
      ],
      { timeout: 18000, maxBuffer: 1024 * 1024 * 8 }
    );

    const loggedIn = /"LOGGED_IN"\s*:\s*true/i.test(homeHtml || '');
    if (!loggedIn) {
      markCookiesStale('LOGIN_REQUIRED (YouTube session revoked)');
      console.warn(
        '[CookieKeeper] Circuit OPEN: cookies.txt session revoked (LOGIN_REQUIRED) — skipping dead cookies until refreshed.'
      );
      return false;
    }

    const sapisidRow = existingRows.find((r) => r.name === 'SAPISID' || r.name === '__Secure-3PAPISID');
    if (sapisidRow?.value) {
      const nowSec = Math.floor(Date.now() / 1000);
      const origin = 'https://www.youtube.com';
      const hash = crypto.createHash('sha1').update(`${nowSec} ${sapisidRow.value} ${origin}`).digest('hex');
      await execFileAsync(
        'curl',
        [
          '-sS',
          '--max-time',
          '10',
          ...proxyArgs,
          '-X',
          'POST',
          '-H',
          'Content-Type: application/json',
          '-H',
          `Origin: ${origin}`,
          '-H',
          'Referer: https://www.youtube.com/',
          '-H',
          `Authorization: SAPISIDHASH ${nowSec}_${hash}`,
          '-H',
          'X-Goog-AuthUser: 0',
          '-H',
          `X-Origin: ${origin}`,
          '-A',
          CHROME_UA,
          '-b',
          tmpOut,
          '-c',
          tmpOut,
          '-d',
          '[658,"-000000000000000000"]',
          'https://www.youtube.com/RotateCookies',
        ],
        { timeout: 14000, maxBuffer: 1024 * 1024 }
      ).catch(() => {});
    }

    if (fs.existsSync(tmpOut)) {
      const rotatedRows = parseNetscapeLines(fs.readFileSync(tmpOut, 'utf8'));
      const freshMap = new Map();
      for (const r of rotatedRows) {
        if (!r.value || r.value === 'EXPIRED' || r.value === 'DELETED') continue;
        if (ROTATABLE_KEYS.has(r.name)) freshMap.set(r.name, r);
      }

      let updatedCount = 0;
      const merged = existingRows.map((row) => {
        const fresh = freshMap.get(row.name);
        if (fresh && fresh.value !== row.value) {
          updatedCount++;
          freshMap.delete(row.name);
          return { ...row, value: fresh.value, expiry: fresh.expiry || row.expiry };
        }
        freshMap.delete(row.name);
        return row;
      });
      for (const extra of freshMap.values()) {
        if (extra.domain.includes('youtube.com')) {
          merged.push(extra);
          updatedCount++;
        }
      }

      if (updatedCount > 0) {
        const atomicTmp = `${masterCookiesPath}.${process.pid}.tmp`;
        fs.writeFileSync(atomicTmp, serializeNetscape(merged), { encoding: 'utf8', mode: 0o600 });
        fs.chmodSync(atomicTmp, 0o600);
        fs.renameSync(atomicTmp, masterCookiesPath);
        lastKnownCookiesMtimeMs = fs.statSync(masterCookiesPath).mtimeMs;
        console.log(
          `[CookieKeeper] Auto-rotated ${updatedCount} backup cookie(s) via ${warpReady ? 'WARP' : 'direct'} (mode 0600).`
        );
      }
    }

    cookieSessionHealthy = true;
    cookieCircuitOpen = false;
    consecutiveFailures = 0;
    circuitReason = null;
    lastRotationAt = Date.now();
    return true;
  } catch (err) {
    consecutiveFailures += 1;
    console.warn(`[CookieKeeper] Heartbeat error (${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES}):`, err?.message || err);
    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      markCookiesStale(`${MAX_CONSECUTIVE_FAILURES} consecutive rotation failures`);
      console.warn('[CookieKeeper] Circuit OPEN after 3 consecutive failures — bypassing backup cookies.');
    }
    return false;
  } finally {
    rotationRunning = false;
    try { if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn); } catch { /* ignore */ }
    try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch { /* ignore */ }
  }
}

export function startCookieKeeperDaemon(getMasterCookiesPathFn) {
  Promise.all([probeWarpProxy(), probePoTokenSidecar()]).then(([warpOk, potOk]) => {
    console.log(
      `[CookieKeeper] WARP SOCKS5 (${WARP_HOST}:${WARP_PORT}): ${warpOk ? 'HEALTHY' : 'OFFLINE'} | PO Token Sidecar (${POT_BASE_URL}): ${potOk ? 'HEALTHY' : 'OFFLINE'}`
    );
    const p = getMasterCookiesPathFn?.();
    if (p) runCookieRotationHeartbeat(p).catch(() => {});
  });

  if (keeperTimer) clearInterval(keeperTimer);
  keeperTimer = setInterval(() => {
    probeWarpProxy().catch(() => {});
    probePoTokenSidecar().catch(() => {});
    const p = getMasterCookiesPathFn?.();
    if (p) runCookieRotationHeartbeat(p).catch(() => {});
  }, KEEPER_INTERVAL_MS);
  keeperTimer.unref?.();
}
