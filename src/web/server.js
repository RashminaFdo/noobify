import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../services/database.js';
import { playerManager } from '../services/playerManager.js';
import { getFfmpegPath } from '../services/binaries.js';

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
      });
    }

    if (pathname === '/api/status') {
      return sendJson(res, 200, {
        bot: client?.user?.tag || 'offline',
        players: playerManager.getAllStatuses(),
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
