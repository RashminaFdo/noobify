import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { Constants, Innertube, Log, Platform, UniversalCache } from 'youtubei.js';

Log.setLevel(Log.Level.NONE);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const OAUTH_CACHE_DIR = path.resolve(__dirname, '../../data/yt-oauth');
const OAUTH_CRED_FILE = path.join(OAUTH_CACHE_DIR, 'youtubei_oauth_credentials');
const DEFAULT_COOKIES_FILE = path.resolve(__dirname, '../../cookies.txt');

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

let innertubeInstance = null;
let innertubePromise = null;
let oauthLoggedIn = false;

export function hasCachedOAuthCredentials() {
  try {
    return fs.existsSync(OAUTH_CRED_FILE) && fs.statSync(OAUTH_CRED_FILE).size > 10;
  } catch {
    return false;
  }
}

export function getYouTubeAuthStatus() {
  const cookiesPath =
    process.env.YTDLP_COOKIES_PATH && fs.existsSync(process.env.YTDLP_COOKIES_PATH)
      ? process.env.YTDLP_COOKIES_PATH
      : fs.existsSync(DEFAULT_COOKIES_FILE)
        ? DEFAULT_COOKIES_FILE
        : null;

  return {
    oauthConnected: Boolean(oauthLoggedIn || innertubeInstance?.session?.logged_in || hasCachedOAuthCredentials()),
    oauthCacheDir: OAUTH_CACHE_DIR,
    cookiesFilePresent: Boolean(cookiesPath),
  };
}

/**
 * Returns the singleton Innertube client backed by persistent UniversalCache in ./data/yt-oauth.
 * Auto-restores cached OAuth2 credentials on startup without ever blocking if unlinked.
 */
export async function getInnertube() {
  if (innertubeInstance) return innertubeInstance;
  if (innertubePromise) return innertubePromise;

  innertubePromise = (async () => {
    fs.mkdirSync(OAUTH_CACHE_DIR, { recursive: true });
    const cache = new UniversalCache(true, OAUTH_CACHE_DIR);
    const yt = await Innertube.create({
      cache,
      generate_session_locally: true,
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

    innertubeInstance = yt;
    return yt;
  })();

  try {
    return await innertubePromise;
  } finally {
    innertubePromise = null;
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
 * Opens an in-process audio stream for a YouTube video via Innertube (TV OAuth2 when linked,
 * ANDROID_VR / IOS / TV_SIMPLY / WEB_EMBEDDED otherwise) using bounded range requests with
 * the exact client-matched User-Agent so YouTube serves audio bytes in ~250ms with zero 403s.
 */
export async function openInnertubeAudioStream(videoId, { preflightMs = 7000 } = {}) {
  const id = extractVideoId(videoId);
  if (!id) {
    return { ok: false, error: 'Invalid YouTube video ID.' };
  }

  let yt;
  try {
    yt = await getInnertube();
  } catch (err) {
    return { ok: false, error: `Innertube init failed: ${err?.message || err}` };
  }

  const loggedIn = Boolean(oauthLoggedIn || yt.session.logged_in);
  const clients = loggedIn
    ? ['TV', 'ANDROID_VR', 'IOS', 'TV_SIMPLY', 'WEB_EMBEDDED']
    : ['ANDROID_VR', 'IOS', 'TV_SIMPLY', 'WEB_EMBEDDED'];
  const CHUNK_SIZE = 524288; // 512 KB bounded chunks
  let lastError = 'No playable YouTube audio stream returned.';

  for (const client of clients) {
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

    const pumpReader = async (reader) => {
      currentReader = reader;
      try {
        while (!stopped && !pass.destroyed && !pass.writableEnded) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0 && !stopped && !pass.destroyed && !pass.writableEnded) {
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
      const fmt = info.chooseFormat({ type: 'audio', quality: 'best', format: 'any' });
      const mediaUrl = await fmt.decipher(yt.session.player);
      if (!mediaUrl) {
        throw new Error('No deciphered audio URL');
      }

      const userAgent =
        Constants.CLIENTS[client]?.USER_AGENT || Constants.STREAM_HEADERS?.['user-agent'] || 'Mozilla/5.0';
      const totalLen = Number(fmt.content_length) || 0;
      const cpn = info.cpn || '';

      const buildRangeUrl = (start, end) => {
        const base = `${mediaUrl}${cpn ? `&cpn=${encodeURIComponent(cpn)}` : ''}`;
        return totalLen > 0 ? `${base}&range=${start}-${end}` : base;
      };

      const firstEnd = totalLen > 0 ? Math.min(CHUNK_SIZE - 1, totalLen - 1) : 0;

      // Guard first-chunk preflight with preflightMs timeout
      preflightTimer = setTimeout(() => {
        aborter.abort(new Error(`Innertube (${client}) timed out waiting for audio bytes`));
      }, preflightMs);

      const firstRes = await fetch(buildRangeUrl(0, firstEnd), {
        headers: { 'User-Agent': userAgent },
        signal: aborter.signal,
      });
      if (!firstRes.ok || !firstRes.body) {
        throw new Error(`HTTP ${firstRes.status} from ${client}`);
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
        throw new Error(`Innertube (${client}) stream ended empty`);
      }

      pass.write(Buffer.from(firstChunk.buffer, firstChunk.byteOffset, firstChunk.byteLength));
      pass.once('close', cleanup);

      // Pump remaining bytes of chunk 0 and all subsequent bounded chunks in background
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

      return { ok: true, stream: pass, client, cleanup };
    } catch (err) {
      cleanup();
      lastError = err?.message || String(err);
    }
  }

  return { ok: false, error: lastError };
}
