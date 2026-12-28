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
const WARP_PROXY_URL = process.env.YTDLP_PROXY || `socks5://${WARP_HOST}:${WARP_PORT}`;
const KEEPER_INTERVAL_MS = 15 * 60 * 1000; // Rotate every 15m (well before Google's ~55m PSIDTS timeout)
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
let cookieSessionHealthy = true;
let lastRotationAt = 0;
let keeperTimer = null;
let rotationRunning = false;

/**
 * Checks whether the local Cloudflare WARP SOCKS5 proxy (127.0.0.1:40000) is accepting connections.
 */
export function probeWarpProxy(timeoutMs = 600) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: WARP_HOST, port: WARP_PORT });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      warpReady = ok;
      warpCheckedAt = Date.now();
      try { sock.destroy(); } catch { /* ignore */ }
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

export function getActiveProxyUrl() {
  if (process.env.YTDLP_PROXY) return process.env.YTDLP_PROXY;
  if (Date.now() - warpCheckedAt > 30_000) {
    probeWarpProxy().catch(() => {});
  }
  return warpReady ? WARP_PROXY_URL : null;
}

export function isCookieSessionHealthy() {
  return cookieSessionHealthy;
}

export function markCookiesFresh() {
  cookieSessionHealthy = true;
}

export function markCookiesStale() {
  cookieSessionHealthy = false;
}

export function getCookieKeeperStatus() {
  return {
    warpProxyActive: warpReady,
    warpProxyUrl: warpReady ? WARP_PROXY_URL : null,
    cookieSessionHealthy,
    lastRotationAt: lastRotationAt ? new Date(lastRotationAt).toISOString() : null,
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
    '# Auto-maintained by Noobify 24/7 Cookie Keeper',
    '',
  ];
  const body = rows.map(
    (r) => `${r.httpOnly ? '#HttpOnly_' : ''}${r.domain}\t${r.includeSub}\t${r.path}\t${r.secure}\t${r.expiry}\t${r.name}\t${r.value}`
  );
  return `${header.join('\n')}${body.join('\n')}\n`;
}

/**
 * Performs a safe, non-destructive session keep-alive & cookie rotation heartbeat
 * through the local WARP proxy so __Secure-1PSIDTS / SIDCC tokens roll forward automatically
 * before Google's ~55-minute expiry window. Never wipes valid cookies if a session is revoked.
 */
export async function runCookieRotationHeartbeat(masterCookiesPath) {
  if (rotationRunning || !masterCookiesPath || !fs.existsSync(masterCookiesPath)) return false;
  rotationRunning = true;

  const tmpIn = path.join(os.tmpdir(), `noobify-ck-in-${process.pid}.txt`);
  const tmpOut = path.join(os.tmpdir(), `noobify-ck-out-${process.pid}.txt`);

  try {
    await probeWarpProxy();
    const raw = fs.readFileSync(masterCookiesPath, 'utf8');
    const existingRows = parseNetscapeLines(raw);
    const hasCritical = existingRows.some((r) => CRITICAL_AUTH_KEYS.has(r.name) && r.value && r.value !== 'EXPIRED');
    if (!hasCritical) {
      cookieSessionHealthy = false;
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
      cookieSessionHealthy = false;
      console.log(
        `[CookieKeeper] cookies.txt session is not logged in on YouTube — bypassing dead cookies and using zero-cookie WARP + PO Token mode.`
      );
      return false;
    }

    // Also ping RotateCookies with SAPISIDHASH to refresh __Secure-1PSIDTS / __Secure-3PSIDTS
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
          '[658,"-0000000000000000000"]',
          'https://www.youtube.com/RotateCookies',
        ],
        { timeout: 14000, maxBuffer: 1024 * 1024 }
      ).catch(() => {});
    }

    // Merge ONLY fresh rotatable cookies back into master (never wipe critical auth cookies!)
    if (fs.existsSync(tmpOut)) {
      const rotatedRows = parseNetscapeLines(fs.readFileSync(tmpOut, 'utf8'));
      const freshMap = new Map();
      for (const r of rotatedRows) {
        if (!r.value || r.value === 'EXPIRED' || r.value === 'DELETED') continue;
        if (ROTATABLE_KEYS.has(r.name)) {
          freshMap.set(r.name, r);
        }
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
        try { fs.chmodSync(masterCookiesPath, 0o600); } catch { /* ignore */ }
        fs.writeFileSync(masterCookiesPath, serializeNetscape(merged), { encoding: 'utf8', mode: 0o600 });
        console.log(`[CookieKeeper] Auto-rotated ${updatedCount} YouTube session cookie(s) via ${warpReady ? 'WARP proxy' : 'direct'} (zero interruption).`);
      }
    }

    cookieSessionHealthy = true;
    lastRotationAt = Date.now();
    return true;
  } catch (err) {
    console.warn('[CookieKeeper] Heartbeat warning:', err?.message || err);
    return false;
  } finally {
    rotationRunning = false;
    try { if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn); } catch { /* ignore */ }
    try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch { /* ignore */ }
  }
}

export function startCookieKeeperDaemon(getMasterCookiesPathFn) {
  probeWarpProxy().then((ok) => {
    console.log(`[CookieKeeper] Local Cloudflare WARP SOCKS5 (${WARP_HOST}:${WARP_PORT}): ${ok ? 'ACTIVE' : 'not detected'}`);
    const p = getMasterCookiesPathFn?.();
    if (p) runCookieRotationHeartbeat(p).catch(() => {});
  });

  if (keeperTimer) clearInterval(keeperTimer);
  keeperTimer = setInterval(() => {
    const p = getMasterCookiesPathFn?.();
    if (p) runCookieRotationHeartbeat(p).catch(() => {});
  }, KEEPER_INTERVAL_MS);
  keeperTimer.unref?.();
}
