import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { ClientType, Constants, Innertube, Log, Platform, UniversalCache } from 'youtubei.js';
import { getMasterCookiesPath } from './binaries.js';
import { resetCookieAlert } from './cookieAlert.js';
import { isCookieSessionHealthy, markCookiesFresh, markCookiesStale } from './cookieKeeper.js';

Log.setLevel(Log.Level.NONE);

// Keep TV client version fresh
if (Constants.CLIENTS?.TV) {
  Constants.CLIENTS.TV.VERSION = '7.20261209.18.00';
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const OAUTH_CACHE_DIR = path.resolve(__dirname, '../../data/yt-oauth');
const OAUTH_CRED_FILE = path.join(OAUTH_CACHE_DIR, 'youtubei_oauth_credentials');
const DEFAULT_COOKIES_FILE = path.resolve(__dirname, '../../cookies.txt');

const AUTH_COOKIE_NAMES = new Set([
  'SAPISID',
  '__Secure-1PAPISID',
  '__Secure-3PAPISID',
  '__Secure-1PSID',
  'LOGIN_INFO',
]);

// Web clients enforce YouTube SABR (cutting off adaptive_formats at 1MB / ~48s with HTTP 403).
// Progressive muxed formats (itag 18) on these clients are non-SABR and stream 100% of the song!
const SABR_WEB_CLIENTS = new Set(['YTMUSIC', 'WEB', 'MWEB']);

// Register JS evaluator required by youtubei.js v18 for player signature / n-parameter deciphering
Platform.shim.eval = async (data, env) => {
  if (typeof data?.output === 'string' && data.output.includes('return process(')) {
    const fn = new Function(data.output);
    return fn();
  }
  const properties = [];
  if (env?.n) {
    properties.push(`n: exportedVars.nFunction(${JSON.stringify(env.n)})`);
  }
  if (env?.sig) {
    properties.push(`sig: exportedVars.sigFunction(${JSON.stringify(env.sig)})`);
  }
  const code = `${data?.output || ''}\nreturn { ${properties.join(', ')} };`;
  return new Function(code)();
};

// Isolated singletons so TV OAuth2 Bearer headers NEVER pollute non-TV clients!
let tvInnertubeInstance = null;
let tvInnertubePromise = null;
let oauthLoggedIn = false;
let tvOAuthConsecutiveUnplayable = 0;
let tvOAuthCircuitOpen = false;
let tvOAuthStatusReason = null;

let anonInnertubeInstance = null;
let anonInnertubePromise = null;

let cookieInnertubeInstance = null;
let cookieInnertubePromise = null;
let cookieFileMtimeMs = 0;

/**
 * Parses Netscape cookies.txt format into an HTTP Cookie header for YouTube.
 */
export function parseNetscapeCookies(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    return { cookieHeader: '', cookieCount: 0, hasAuthCookies: false };
  }
  const map = new Map();
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Allow #HttpOnly_ prefix used by some Netscape cookie exporters
    const cleaned = trimmed.startsWith('#HttpOnly_') ? trimmed.slice('#HttpOnly_'.length) : trimmed;
    if (cleaned.startsWith('#')) continue;
    const cols = cleaned.split('\t');
    if (cols.length < 7) continue;
    const domain = (cols[0] || '').toLowerCase();
    const name = (cols[5] || '').trim();
    const value = (cols[6] || '').trim();
    if (!name || !value) continue;
    if (!domain.includes('youtube.com') && !domain.includes('google.com')) continue;
    map.set(name, value);
  }

  let hasAuthCookies = false;
  for (const name of AUTH_COOKIE_NAMES) {
    if (map.has(name)) {
      hasAuthCookies = true;
      break;
    }
  }

  const cookieHeader = Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

  return {
    cookieHeader,
    cookieCount: map.size,
    hasAuthCookies,
  };
}

/**
 * Validates and saves a Netscape cookies.txt file to disk (0o600),
 * immediately invalidating the cached cookie Innertube client for instant hot-reload.
 */
export function saveMasterCookiesTxt(rawText) {
  const parsed = parseNetscapeCookies(rawText);
  if (parsed.cookieCount === 0 || !parsed.hasAuthCookies) {
    throw new Error(
      'Invalid or unauthenticated cookies.txt. Make sure you exported YouTube cookies in Netscape format while signed in (from an Incognito https://www.youtube.com/robots.txt tab).'
    );
  }

  const targetPath = process.env.YTDLP_COOKIES_PATH || DEFAULT_COOKIES_FILE;
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  try { fs.chmodSync(targetPath, 0o600); } catch { /* ignore if not yet created */ }
  fs.writeFileSync(targetPath, rawText, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(targetPath, 0o600); } catch { /* ignore */ }

  // Reset cached cookie client & expiry alert so fresh cookies take over immediately
  cookieInnertubeInstance = null;
  cookieInnertubePromise = null;
  cookieFileMtimeMs = 0;
  markCookiesFresh();
  resetCookieAlert();

  return {
    cookieCount: parsed.cookieCount,
    hasAuthCookies: parsed.hasAuthCookies,
    path: targetPath,
  };
}

export function hasCachedOAuthCredentials() {
  try {
    return fs.existsSync(OAUTH_CRED_FILE) && fs.statSync(OAUTH_CRED_FILE).size > 10;
  } catch {
    return false;
  }
}

export function getYouTubeAuthStatus() {
  const cookiesPath = getMasterCookiesPath();
  let cookiesAuthValid = false;
  let cookieCount = 0;
  let cookiesFileMode = null;

  if (cookiesPath) {
    try {
      const stat = fs.statSync(cookiesPath);
      cookiesFileMode = (stat.mode & 0o777).toString(8).padStart(3, '0');
      const raw = fs.readFileSync(cookiesPath, 'utf8');
      const parsed = parseNetscapeCookies(raw);
      cookiesAuthValid = parsed.hasAuthCookies;
      cookieCount = parsed.cookieCount;
    } catch {
      // ignore
    }
  }

  return {
    oauthConnected: Boolean(oauthLoggedIn || tvInnertubeInstance?.session?.logged_in || hasCachedOAuthCredentials()),
    tvOAuthCircuitOpen,
    tvOAuthStatusReason,
    oauthCacheDir: OAUTH_CACHE_DIR,
    cookiesFilePresent: Boolean(cookiesPath),
    cookiesAuthValid,
    cookieCount,
    cookiesFileMode,
  };
}

/**
 * Returns the cookie-authenticated Innertube client backed by master cookies.txt.
 * Immediately returns null when CookieKeeper's circuit breaker is open so dead cookies are NEVER sent!
 */
export async function getCookieInnertube() {
  if (!isCookieSessionHealthy()) {
    return null;
  }
  const masterPath = getMasterCookiesPath();
  if (!masterPath) {
    cookieInnertubeInstance = null;
    cookieFileMtimeMs = 0;
    return null;
  }

  let stat;
  try {
    stat = fs.statSync(masterPath);
  } catch {
    return null;
  }

  if (cookieInnertubeInstance && cookieFileMtimeMs === stat.mtimeMs) {
    return cookieInnertubeInstance;
  }
  if (cookieInnertubePromise && cookieFileMtimeMs === stat.mtimeMs) {
    return cookieInnertubePromise;
  }

  const mtime = stat.mtimeMs;
  cookieFileMtimeMs = mtime;

  cookieInnertubePromise = (async () => {
    const raw = fs.readFileSync(masterPath, 'utf8');
    const parsed = parseNetscapeCookies(raw);
    if (!parsed.hasAuthCookies) {
      cookieInnertubeInstance = null;
      return null;
    }
    fs.mkdirSync(OAUTH_CACHE_DIR, { recursive: true });
    const yt = await Innertube.create({
      cookie: parsed.cookieHeader,
      cache: new UniversalCache(true, OAUTH_CACHE_DIR),
      retrieve_player: true,
    });
    cookieInnertubeInstance = yt;
    return yt;
  })();

  try {
    return await cookieInnertubePromise;
  } catch (err) {
    console.error('[YouTubeAuth] Cookie Innertube init failed:', err?.message || err);
    cookieInnertubeInstance = null;
    return null;
  } finally {
    cookieInnertubePromise = null;
  }
}

/**
 * Returns the unauthenticated Innertube client (no Bearer/Cookie headers) for fast ANDROID_VR/IOS playback.
 */
export async function getAnonInnertube() {
  if (anonInnertubeInstance) return anonInnertubeInstance;
  if (anonInnertubePromise) return anonInnertubePromise;

  fs.mkdirSync(OAUTH_CACHE_DIR, { recursive: true });
  anonInnertubePromise = Innertube.create({
    cache: new UniversalCache(true, OAUTH_CACHE_DIR),
    generate_session_locally: true,
    retrieve_player: true,
  }).then((yt) => {
    anonInnertubeInstance = yt;
    return yt;
  });

  try {
    return await anonInnertubePromise;
  } finally {
    anonInnertubePromise = null;
  }
}

/**
 * Returns the TV OAuth2 Innertube client backed by persistent UniversalCache in ./data/yt-oauth.
 * Auto-restores cached OAuth2 credentials on startup without ever blocking if unlinked.
 */
export async function getInnertube() {
  if (tvInnertubeInstance) return tvInnertubeInstance;
  if (tvInnertubePromise) return tvInnertubePromise;

  tvInnertubePromise = (async () => {
    fs.mkdirSync(OAUTH_CACHE_DIR, { recursive: true });
    const cache = new UniversalCache(true, OAUTH_CACHE_DIR);
    const yt = await Innertube.create({
      client_type: ClientType.TV,
      cache,
      retrieve_player: true,
    });

    yt.session.on('update-credentials', async () => {
      try {
        oauthLoggedIn = true;
        await yt.session.oauth.cacheCredentials();
        console.log('[YouTubeAuth] Auto-refreshed & cached OAuth2 credentials.');
      } catch (err) {
        console.error('[YouTubeAuth] Failed to cache refreshed credentials:', err?.message || err);
      }
    });

    yt.session.on('auth', async () => {
      try {
        oauthLoggedIn = true;
        await yt.session.oauth.cacheCredentials();
      } catch {
        // ignore
      }
    });

    // ONLY auto-sign-in on boot if cached credentials already exist on disk!
    if (hasCachedOAuthCredentials()) {
      try {
        await yt.session.signIn();
        oauthLoggedIn = Boolean(yt.session.logged_in);
        console.log(`[YouTubeAuth] Restored persistent YouTube TV OAuth2 session (logged_in=${oauthLoggedIn}).`);
      } catch (err) {
        console.error('[YouTubeAuth] Cached OAuth2 restore failed:', err?.message || err);
      }
    }

    tvInnertubeInstance = yt;
    return yt;
  })();

  try {
    return await tvInnertubePromise;
  } finally {
    tvInnertubePromise = null;
  }
}

/**
 * Starts the official YouTube TV OAuth2 Device-Code flow (https://www.google.com/device).
 * Resolves as soon as the 8-character device code is issued (or immediately if already linked & !force).
 */
export async function startYouTubeDeviceLogin({ force = false, onCode, onSuccess, onError } = {}) {
  const yt = await getInnertube();

  if (force) {
    try {
      await yt.session.oauth.removeCache();
    } catch {
      // ignore
    }
    oauthLoggedIn = false;
  } else if (yt.session.logged_in && hasCachedOAuthCredentials()) {
    oauthLoggedIn = true;
    return { alreadyLoggedIn: true };
  }

  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanupPending = () => {
      clearTimeout(timer);
      yt.session.off('auth-pending', handlePending);
    };

    const handlePending = (data) => {
      cleanupPending();
      const payload = {
        alreadyLoggedIn: false,
        verificationUrl: data.verification_url || 'https://www.google.com/device',
        userCode: data.user_code,
        expiresIn: data.expires_in || 1800,
      };
      try {
        onCode?.(payload);
      } catch {
        // ignore callback error
      }
      if (!settled) {
        settled = true;
        resolve(payload);
      }
    };

    const handleAuth = async ({ credentials }) => {
      yt.session.off('auth-error', handleError);
      oauthLoggedIn = true;
      try {
        await yt.session.oauth.cacheCredentials();
        console.log('[YouTubeAuth] Permanent YouTube TV OAuth2 linked & saved to data/yt-oauth!');
      } catch (err) {
        console.error('[YouTubeAuth] Error caching new credentials:', err?.message || err);
      }
      try {
        await onSuccess?.(credentials);
      } catch {
        // ignore
      }
      if (!settled) {
        settled = true;
        resolve({ alreadyLoggedIn: true });
      }
    };

    const handleError = async (err) => {
      cleanupPending();
      yt.session.off('auth', handleAuth);
      const message = err?.message || String(err);
      console.error('[YouTubeAuth] OAuth2 device flow error:', message);
      try {
        await onError?.(err);
      } catch {
        // ignore
      }
      if (!settled) {
        settled = true;
        reject(err instanceof Error ? err : new Error(message));
      }
    };

    const timer = setTimeout(() => {
      cleanupPending();
      if (!settled) {
        settled = true;
        reject(new Error('Timed out waiting for YouTube OAuth2 device code.'));
      }
    }, 15000);

    yt.session.once('auth-pending', handlePending);
    yt.session.once('auth', handleAuth);
    yt.session.once('auth-error', handleError);

    yt.session.signIn().catch((err) => {
      handleError(err);
    });
  });
}

/**
 * Extracts an 11-character YouTube video ID from any YouTube URL or raw ID.
 */
export function extractVideoId(urlOrId) {
  if (!urlOrId || typeof urlOrId !== 'string') return null;
  const trimmed = urlOrId.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host === 'youtu.be' || host.endsWith('.youtu.be')) {
      const seg = parsed.pathname.split('/').filter(Boolean)[0];
      if (seg && /^[a-zA-Z0-9_-]{11}$/.test(seg)) return seg;
    }
    if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
      const v = parsed.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = parsed.pathname.split('/').filter(Boolean);
      const idx = parts.findIndex((p) => ['shorts', 'live', 'embed', 'v'].includes(p));
      if (idx !== -1 && parts[idx + 1] && /^[a-zA-Z0-9_-]{11}$/.test(parts[idx + 1])) {
        return parts[idx + 1];
      }
    }
  } catch {
    // not a valid URL
  }
  return null;
}

/**
 * Opens an in-process audio stream for a YouTube video via isolated Innertube clients:
 *  1) Cookie-authenticated Innertube (YTMUSIC, WEB, MWEB, TV) if valid cookies.txt is present
 *  2) TV OAuth2 Innertube (TV) if linked
 *  3) Unauthenticated Innertube (ANDROID_VR, IOS, TV_SIMPLY, WEB_EMBEDDED)
 * Uses bounded 512KB range chunks with the exact client-matched User-Agent (<300ms startup!).
 */
export async function openInnertubeAudioStream(videoId, { preflightMs = 7000 } = {}) {
  const id = extractVideoId(videoId);
  if (!id) {
    return { ok: false, error: 'Invalid YouTube video ID.' };
  }

  const attempts = [];
  if (isCookieSessionHealthy()) {
    attempts.push(
      { getYt: getCookieInnertube, client: 'YTMUSIC', label: 'COOKIE:YTMUSIC' },
      { getYt: getCookieInnertube, client: 'WEB', label: 'COOKIE:WEB' },
      { getYt: getCookieInnertube, client: 'MWEB', label: 'COOKIE:MWEB' }
    );
  }

  if (!tvOAuthCircuitOpen && (oauthLoggedIn || hasCachedOAuthCredentials())) {
    attempts.push({
      getYt: async () => {
        const tvYt = await getInnertube();
        return tvYt?.session?.logged_in ? tvYt : null;
      },
      client: 'TV',
      label: 'OAUTH:TV',
    });
  }

  attempts.push(
    { getYt: getAnonInnertube, client: 'ANDROID_VR', label: 'ANON:ANDROID_VR' },
    { getYt: getAnonInnertube, client: 'IOS', label: 'ANON:IOS' }
  );

  const CHUNK_SIZE = 10 * 1024 * 1024; // 10 MB bounded chunks (matches youtubei.js FormatUtils)
  let lastError = 'No playable YouTube audio stream returned.';
  let skipRemainingCookieClients = false;

  for (const { getYt, client, label } of attempts) {
    if (skipRemainingCookieClients && label.startsWith('COOKIE:')) {
      continue;
    }

    let yt = null;
    try {
      yt = await getYt();
    } catch (err) {
      lastError = err?.message || String(err);
      if (label.startsWith('COOKIE:')) skipRemainingCookieClients = true;
      continue;
    }
    if (!yt) {
      if (label.startsWith('COOKIE:')) skipRemainingCookieClients = true;
      continue;
    }
    const aborter = new AbortController();
    let stopped = false;
    let preflightTimer = null;
    let currentReader = null;
    let drainResolver = null;
    const pass = new PassThrough({ highWaterMark: 262144 });

    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(preflightTimer);
      try {
        aborter.abort();
      } catch {
        // ignore
      }
      if (currentReader) {
        currentReader.cancel().catch(() => {});
        currentReader = null;
      }
      if (drainResolver) {
        const resolve = drainResolver;
        drainResolver = null;
        resolve();
      }
      if (!pass.destroyed) {
        pass.destroy();
      }
    };

    const waitDrain = () =>
      new Promise((resolve) => {
        if (stopped || pass.destroyed || pass.writableEnded) {
          resolve();
          return;
        }
        const onDone = () => {
          drainResolver = null;
          pass.off('drain', onDone);
          pass.off('close', onDone);
          pass.off('error', onDone);
          resolve();
        };
        drainResolver = onDone;
        pass.once('drain', onDone);
        pass.once('close', onDone);
        pass.once('error', onDone);
      });

    const pumpReader = async (reader, onBytes = null) => {
      currentReader = reader;
      try {
        while (!stopped && !pass.destroyed && !pass.writableEnded) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0 && !stopped && !pass.destroyed && !pass.writableEnded) {
            if (onBytes) onBytes(value.byteLength);
            const ok = pass.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
            if (!ok) {
              await waitDrain();
            }
          }
        }
      } finally {
        if (currentReader === reader) currentReader = null;
      }
    };

    try {
      const info = await yt.getBasicInfo(id, { client });
      const userAgent =
        Constants.CLIENTS[client]?.USER_AGENT || Constants.STREAM_HEADERS?.['user-agent'] || 'Mozilla/5.0';

      if (SABR_WEB_CLIENTS.has(client)) {
        // Non-SABR progressive stream (itag 18) — streams 100% of the track without 1MB 403 cutoffs!
        const fmt = (info.streaming_data?.formats || []).find(
          (f) => f.has_audio && (f.url || f.signature_cipher || f.cipher)
        );
        if (!fmt) {
          throw new Error(`No progressive non-SABR format on ${label}`);
        }
        const mediaUrl = await fmt.decipher(yt.session.player);
        if (!mediaUrl) {
          throw new Error('No deciphered progressive audio URL');
        }

        preflightTimer = setTimeout(() => {
          aborter.abort(new Error(`Innertube (${label}) timed out waiting for audio bytes`));
        }, preflightMs);

        const firstRes = await fetch(mediaUrl, {
          headers: { 'User-Agent': userAgent },
          signal: aborter.signal,
        });
        if (!firstRes.ok || !firstRes.body) {
          throw new Error(`HTTP ${firstRes.status} from ${label}`);
        }

        const expectedBytes = Number(firstRes.headers.get('content-length')) || 0;
        const firstReader = firstRes.body.getReader();
        currentReader = firstReader;
        let firstChunk = null;
        while (!stopped) {
          const { value, done } = await firstReader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            firstChunk = value;
            break;
          }
        }

        clearTimeout(preflightTimer);
        preflightTimer = null;

        if (!firstChunk) {
          throw new Error(`Innertube (${label}) stream ended empty`);
        }

        let receivedBytes = firstChunk.byteLength;
        pass.write(Buffer.from(firstChunk.buffer, firstChunk.byteOffset, firstChunk.byteLength));
        pass.once('close', cleanup);

        (async () => {
          try {
            await pumpReader(firstReader, (n) => {
              receivedBytes += n;
            });

            // Auto-reconnect up to 2 times if the TCP socket ever drops before 100% of the song
            let resumeAttempts = 0;
            while (
              !stopped &&
              !pass.destroyed &&
              !pass.writableEnded &&
              expectedBytes > 0 &&
              receivedBytes < expectedBytes &&
              resumeAttempts < 2
            ) {
              resumeAttempts++;
              const resumeRes = await fetch(mediaUrl, {
                headers: {
                  'User-Agent': userAgent,
                  Range: `bytes=${receivedBytes}-`,
                },
                signal: aborter.signal,
              });
              if (resumeRes.status !== 206 || !resumeRes.body) {
                break;
              }
              await pumpReader(resumeRes.body.getReader(), (n) => {
                receivedBytes += n;
              });
            }

            if (!stopped && !pass.writableEnded && !pass.destroyed) {
              pass.end();
            }
          } catch (err) {
            if (!stopped && !pass.destroyed) {
              pass.destroy(err instanceof Error ? err : new Error(String(err)));
            }
          }
        })();

        return { ok: true, stream: pass, client: `${label}:itag${fmt.itag}`, cleanup };
      }

      // Non-SABR mobile/VR clients (ANDROID_VR, IOS, TV, TV_SIMPLY, WEB_EMBEDDED)
      const fmt = info.chooseFormat({ type: 'audio', quality: 'best', format: 'any' });
      const mediaUrl = await fmt.decipher(yt.session.player);
      if (!mediaUrl) {
        throw new Error('No deciphered audio URL');
      }

      const totalLen = Number(fmt.content_length) || 0;
      const cpn = info.cpn || '';

      const buildRangeUrl = (start, end) => {
        const base = `${mediaUrl}${cpn ? `&cpn=${encodeURIComponent(cpn)}` : ''}`;
        return totalLen > 0 ? `${base}&range=${start}-${end}` : base;
      };

      const firstEnd = totalLen > 0 ? Math.min(CHUNK_SIZE - 1, totalLen - 1) : 0;

      preflightTimer = setTimeout(() => {
        aborter.abort(new Error(`Innertube (${label}) timed out waiting for audio bytes`));
      }, preflightMs);

      const firstRes = await fetch(buildRangeUrl(0, firstEnd), {
        headers: { 'User-Agent': userAgent },
        signal: aborter.signal,
      });
      if (!firstRes.ok || !firstRes.body) {
        throw new Error(`HTTP ${firstRes.status} from ${label}`);
      }

      const firstReader = firstRes.body.getReader();
      currentReader = firstReader;
      let firstChunk = null;
      while (!stopped) {
        const { value, done } = await firstReader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          firstChunk = value;
          break;
        }
      }

      clearTimeout(preflightTimer);
      preflightTimer = null;

      if (!firstChunk) {
        throw new Error(`Innertube (${label}) stream ended empty`);
      }

      pass.write(Buffer.from(firstChunk.buffer, firstChunk.byteOffset, firstChunk.byteLength));
      pass.once('close', cleanup);

      (async () => {
        try {
          await pumpReader(firstReader);

          if (totalLen > 0) {
            for (let start = firstEnd + 1; start < totalLen && !stopped && !pass.destroyed; start += CHUNK_SIZE) {
              const end = Math.min(start + CHUNK_SIZE - 1, totalLen - 1);
              let chunkRes = null;
              let lastChunkErr = null;
              for (let attempt = 0; attempt < 2 && !stopped; attempt++) {
                try {
                  const res = await fetch(buildRangeUrl(start, end), {
                    headers: { 'User-Agent': userAgent },
                    signal: aborter.signal,
                  });
                  if (!res.ok || !res.body) {
                    throw new Error(`HTTP ${res.status}`);
                  }
                  chunkRes = res;
                  break;
                } catch (err) {
                  lastChunkErr = err;
                  if (stopped || aborter.signal.aborted) break;
                }
              }
              if (stopped || pass.destroyed) break;
              if (!chunkRes) {
                throw lastChunkErr || new Error('Chunk fetch failed');
              }
              await pumpReader(chunkRes.body.getReader());
            }
          }

          if (!stopped && !pass.writableEnded && !pass.destroyed) {
            pass.end();
          }
        } catch (err) {
          if (!stopped && !pass.destroyed) {
            pass.destroy(err instanceof Error ? err : new Error(String(err)));
          }
        }
      })();

      return { ok: true, stream: pass, client: label, cleanup };
    } catch (err) {
      cleanup();
      lastError = err?.message || String(err);
      if (label.startsWith('COOKIE:') && /sign in|not a bot|login|unavailable|no matching/i.test(lastError)) {
        skipRemainingCookieClients = true;
        markCookiesStale(`Innertube ${label}: ${lastError.slice(0, 80)}`);
      }
      if (label === 'OAUTH:TV' && /unplayable|reload|login|not a bot|no matching/i.test(lastError)) {
        tvOAuthConsecutiveUnplayable += 1;
        if (tvOAuthConsecutiveUnplayable >= 2) {
          tvOAuthCircuitOpen = true;
          tvOAuthStatusReason = 'Token refreshed, but YouTube TV client blocked music streams';
        }
      }
    }
  }

  return { ok: false, error: lastError };
}
