import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../services/database.js';
import { playerManager } from '../services/playerManager.js';
import { getFfmpegPath } from '../services/binaries.js';
import { getCookieKeeperStatus } from '../services/cookieKeeper.js';
import { getYouTubeAuthStatus, saveMasterCookiesTxt, startYouTubeDeviceLogin } from '../services/youtubeAuth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_PUBLIC_DIR = path.resolve(__dirname, '../../web/public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(payload));
}

export function createNoobifyHttpServer(client = null, database = db) {
  return http.createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    // -----------------------------------------------------------------------
    // API ROUTES
    // -----------------------------------------------------------------------
    if (pathname === '/api/health') {
      const ytAuth = getYouTubeAuthStatus();
      const ck = getCookieKeeperStatus();
      return sendJson(res, 200, {
        status: 'ok',
        name: 'Noobify',
        community: 'Noobverse',
        bot: client?.user?.tag || 'offline',
        guilds: client?.guilds?.cache?.size || 0,
        pingMs: client?.ws?.ping ?? null,
        uptimeSec: Math.floor(process.uptime()),
        activePlayers: playerManager.getAllStatuses().length,
        ffmpegReady: Boolean(getFfmpegPath()),
        daveVoiceReady: true,
        ytOAuthReady: ytAuth.oauthConnected,
        tvOAuthCircuitOpen: ytAuth.tvOAuthCircuitOpen,
        cookiesFileMode: ytAuth.cookiesFileMode,
        warpProxyActive: ck.warpProxyActive,
        poTokenSidecarActive: ck.poTokenSidecarActive,
        cookieSessionHealthy: ck.cookieSessionHealthy,
        cookieCircuitOpen: ck.cookieCircuitOpen,
        cookieCircuitReason: ck.circuitReason,
        lastRotationAt: ck.lastRotationAt,
        activeFallbackCount: ck.activeFallbackCount,
        lastFallbackProvider: ck.lastFallbackProvider,
      });
    }

    // Loopback-only internal trigger to generate a live YouTube TV OAuth2 device code
    if (pathname === '/internal/yt-login' && req.method === 'POST') {
      const remoteAddr = req.socket?.remoteAddress || '';
      const isLoopback = remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1';
      if (!isLoopback) {
        return sendJson(res, 403, { error: 'Forbidden: loopback access only.' });
      }
      const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
      startYouTubeDeviceLogin({ force })
        .then((result) => {
          if (result.alreadyLoggedIn) {
            return sendJson(res, 200, { status: 'already_linked' });
          }
          return sendJson(res, 200, {
            status: 'pending',
            verificationUrl: result.verificationUrl,
            userCode: result.userCode,
            expiresIn: result.expiresIn,
          });
        })
        .catch((err) => {
          return sendJson(res, 500, { error: err?.message || 'Failed to start YouTube OAuth2 device login.' });
        });
      return;
    }

    // Loopback-only hot-reload for YouTube cookies.txt (zero bot restart / zero voice interruption!)
    if (pathname === '/internal/yt-cookies' && req.method === 'POST') {
      const remoteAddr = req.socket?.remoteAddress || '';
      const isLoopback = remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1';
      if (!isLoopback) {
        return sendJson(res, 403, { error: 'Forbidden: loopback access only.' });
      }
      const chunks = [];
      let totalBytes = 0;
      req.on('data', (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes <= 512 * 1024) chunks.push(chunk);
      });
      req.on('end', () => {
        if (totalBytes > 512 * 1024) {
          return sendJson(res, 413, { ok: false, error: 'Cookie payload too large (max 512 KB).' });
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          const saved = saveMasterCookiesTxt(String(parsed.cookiesText || ''));
          console.log(`[Noobify Web] Hot-reloaded ${saved.cookieCount} YouTube cookies live (zero restart).`);
          return sendJson(res, 200, { ok: true, cookieCount: saved.cookieCount, hotReloaded: true });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Invalid cookies payload.' });
        }
      });
      return;
    }

    if (pathname === '/api/status') {
      const voiceSessions = [];
      if (client?.guilds?.cache) {
        for (const guild of client.guilds.cache.values()) {
          const byCh = new Map();
          for (const vs of guild.voiceStates.cache.values()) {
            if (!vs.channelId) continue;
            if (!byCh.has(vs.channelId)) {
              const ch = vs.channel || guild.channels.cache.get(vs.channelId);
              byCh.set(vs.channelId, {
                guildId: guild.id,
                channelId: vs.channelId,
                channelName: ch?.name || 'Voice Channel',
                members: [],
              });
            }
            const m = vs.member;
            byCh.get(vs.channelId).members.push({
              id: vs.id,
              displayName: m?.displayName || m?.user?.globalName || m?.user?.username || '',
              avatarUrl: m?.user?.displayAvatarURL?.({ size: 64, extension: 'png' }) || '',
              mute: Boolean(vs.selfMute || vs.serverMute),
              deaf: Boolean(vs.selfDeaf || vs.serverDeaf),
              streaming: Boolean(vs.streaming),
              bot: Boolean(m?.user?.bot),
            });
          }
          voiceSessions.push(...byCh.values());
        }
      }
      return sendJson(res, 200, {
        bot: client?.user?.tag || 'offline',
        players: playerManager.getAllStatuses(),
        voiceSessions,
      });
    }

    // Strictly ONLY public playlists are ever exposed over HTTP!
    if (pathname === '/api/playlists/public') {
      const guildId = url.searchParams.get('guildId') || null;
      const playlists = database.getPublicPlaylistsForWeb(guildId, 50);
      return sendJson(res, 200, { playlists });
    }

    if (pathname.startsWith('/api/playlists/public/')) {
      const id = pathname.slice('/api/playlists/public/'.length).trim();
      const playlist = database.getPlaylistById(id);
      if (!playlist || playlist.visibility !== 'public') {
        return sendJson(res, 404, { error: 'Public playlist not found.' });
      }
      const tracks = database.getPlaylistTracks(playlist.id);
      return sendJson(res, 200, { playlist, tracks });
    }

    if (pathname === '/api/leaderboard') {
      const guildId = url.searchParams.get('guildId') || null;
      const data = database.getGuildLeaderboard(guildId, 10);
      return sendJson(res, 200, data);
    }

    // -----------------------------------------------------------------------
    // SERVE BUILT-IN WEB DASHBOARD STATIC FILES
    // -----------------------------------------------------------------------
    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const safePath = path.resolve(WEB_PUBLIC_DIR, relPath);
    if (safePath.startsWith(WEB_PUBLIC_DIR) && fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
      const ext = path.extname(safePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      });
      fs.createReadStream(safePath).pipe(res);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });
}

export function startWebServer(client = null, port = Number(process.env.PORT || 3080)) {
  const server = createNoobifyHttpServer(client, db);
  server.listen(port, () => {
    console.log(`[Noobify Web] Live Dashboard & Public Playlist API running at http://localhost:${port}`);
  });
  return server;
}
