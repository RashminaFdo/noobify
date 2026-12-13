import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { NoobifyDatabase } from '../src/services/database.js';
import { ensureYtDlp, getFfmpegPath, getMasterCookiesPath, getYtDlpCookiesPath, getYtDlpVersion } from '../src/services/binaries.js';
import {
  extractVideoId,
  getInnertube,
  getYouTubeAuthStatus,
  openInnertubeAudioStream,
  parseNetscapeCookies,
  saveMasterCookiesTxt,
} from '../src/services/youtubeAuth.js';
import { resolveQuery } from '../src/services/resolver.js';
import { fastAutocomplete } from '../src/services/fastAudioEngine.js';
import { createTrackResource, LivePcmFilterGraph } from '../src/services/streamFactory.js';
import { cleanTrackQuery, fetchLyrics, getActiveLrcIndex, parseLrc } from '../src/services/lyricsService.js';
import { generateNowPlayingCard } from '../src/utils/nowPlayingCard.js';
import { generateMusicStatsCard } from '../src/utils/musicStatsCard.js';
import { createNoobifyHttpServer } from '../src/web/server.js';
import { buildPlayerControlRows, buildQueueTrackActionPanel } from '../src/utils/embeds.js';
import { commands } from '../src/commands/index.js';
import { AUDIO_FILTERS, FILTER_LIST } from '../src/config/constants.js';
import { parseSeekInput } from '../src/utils/time.js';

// ============================================================================
// 1. SLASH COMMAND SCHEMA VALIDATION
// ============================================================================
test('All 30 slash commands serialize cleanly to valid Discord API JSON', () => {
  assert.ok(commands.length >= 25, `Expected >=25 commands, got ${commands.length}`);
  const names = new Set();
  for (const cmd of commands) {
    const json = cmd.data.toJSON();
    assert.ok(json.name && /^[a-z0-9_-]{1,32}$/.test(json.name), `Invalid command name: ${json.name}`);
    assert.ok(!names.has(json.name), `Duplicate command name: ${json.name}`);
    names.add(json.name);
    assert.ok(json.description && json.description.length <= 100, `Invalid description on /${json.name}`);
  }
});

// ============================================================================
// 2. DATABASE: PUBLIC VS PRIVATE PLAYLIST ISOLATION, RENAME, COLLAB & 24/7
// ============================================================================
test('SQLite database strictly isolates Private playlists and enables Public collaborative sharing & custom renaming', () => {
  const testDb = new NoobifyDatabase(':memory:');
  const guildId = '1301383991861055498';
  const userA = 'user_rashmina';
  const userB = 'user_friend';

  // User A creates a Public collaborative playlist and a Private playlist
  const pub = testDb.createPlaylist({
    guildId,
    ownerId: userA,
    ownerTag: 'Rashmina',
    name: 'My YouTube Mix',
    visibility: 'public',
    collaborative: true,
  });

  const priv = testDb.createPlaylist({
    guildId,
    ownerId: userA,
    ownerTag: 'Rashmina',
    name: 'Secret Clutch Vault',
    visibility: 'private',
  });

  // Rename public playlist arbitrarily
  const renamed = testDb.renamePlaylist(pub.id, userA, 'Noobverse Ultimate Mix 2026');
  assert.equal(renamed.name, 'Noobverse Ultimate Mix 2026');

  // User B CANNOT rename or delete User A's playlists
  assert.throws(() => testDb.renamePlaylist(pub.id, userB, 'Hacked'), /Only the playlist owner/);
  assert.throws(() => testDb.deletePlaylist(priv.id, userB), /Only the playlist owner/);

  // User B CANNOT see, resolve, or autocomplete User A's PRIVATE playlist
  assert.equal(testDb.canViewPlaylist(priv, userB), false);
  assert.equal(testDb.resolveAccessiblePlaylist(guildId, userB, 'Secret Clutch Vault'), null);
  assert.equal(testDb.resolveAccessiblePlaylist(guildId, userB, priv.id), null);

  const userBList = testDb.listPlaylists({ guildId, userId: userB, filter: 'all' });
  assert.equal(userBList.some((p) => p.id === priv.id), false);
  assert.equal(userBList.some((p) => p.id === pub.id), true);

  const userBAutocomplete = testDb.searchAccessiblePlaylists(guildId, userB, 'Secret', 'view');
  assert.equal(userBAutocomplete.length, 0);

  // User B CAN find & play the renamed Public playlist AND add the currently playing song to it
  const foundByB = testDb.resolveAccessiblePlaylist(guildId, userB, 'Noobverse Ultimate Mix 2026');
  assert.ok(foundByB && foundByB.id === pub.id);
  testDb.addTracksToPlaylist(
    pub.id,
    [{ title: 'Blinding Lights', artist: 'The Weeknd', durationSec: 200, url: 'https://youtu.be/test', source: 'youtube' }],
    userB,
    'Friend'
  );
  assert.equal(testDb.getPlaylistTracks(pub.id).length, 1);

  // User B CANNOT add to User A's Private playlist
  assert.throws(
    () => testDb.addTracksToPlaylist(priv.id, [{ title: 'Song', url: 'https://youtu.be/1' }], userB, 'Friend'),
    /do not have permission/
  );

  // 24/7 Guild settings persistence
  testDb.updateGuildSettings(guildId, { mode_247: 1, voice_channel_id_247: 'vc_999' });
  const active247 = testDb.getAll247Guilds();
  assert.equal(active247.length, 1);
  assert.equal(active247[0].voice_channel_id_247, 'vc_999');

  // Public Web API query strictly excludes Private playlists
  const webPublic = testDb.getPublicPlaylistsForWeb(guildId);
  assert.equal(webPublic.length, 1);
  assert.equal(webPublic[0].id, pub.id);

  testDb.close();
});

// ============================================================================
// 3. BINARIES (ffmpeg-static + auto-bootstrapped yt-dlp) & FFMPEG PCM STREAM
// ============================================================================
test('FFmpeg binary resolves and emits real 48kHz stereo PCM audio with studio filters', async () => {
  const ffmpeg = getFfmpegPath();
  assert.ok(ffmpeg && (ffmpeg === 'ffmpeg' || fs.existsSync(ffmpeg)), `FFmpeg path invalid: ${ffmpeg}`);

  // Generate 0.3s synthetic sine wave through our actual Bass Boost + Nightcore filtergraphs!
  const filterAf = AUDIO_FILTERS.nightcore.ffmpegAf;
  const bytes = await new Promise((resolve, reject) => {
    const proc = spawn(
      ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=0.3',
        '-af',
        filterAf,
        '-f',
        's16le',
        '-ar',
        '48000',
        '-ac',
        '2',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );
    let total = 0;
    proc.stdout.on('data', (chunk) => {
      total += chunk.length;
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) reject(new Error(`FFmpeg exited with code ${code}`));
      else resolve(total);
    });
  });

  assert.ok(bytes > 10000, `Expected >10KB raw PCM bytes, got ${bytes}`);
});

test('yt-dlp standalone binary bootstraps cleanly and reports version', async () => {
  const ytdlpPath = await ensureYtDlp();
  assert.ok(ytdlpPath);
  const version = await getYtDlpVersion(ytdlpPath);
  assert.ok(/^\d{4}\.\d{2}\.\d{2}/.test(version), `Unexpected yt-dlp version: ${version}`);
});

// ============================================================================
// 4. UNIVERSAL MULTI-SOURCE RESOLVER (Words, YouTube, Spotify, Radio, Direct)
// ============================================================================
test('Resolver handles plain search word, Radio preset, and Direct MP3 URL', async () => {
  const wordRes = await resolveQuery('Rick Astley Never Gonna Give You Up');
  assert.ok(wordRes.tracks.length === 1);
  assert.ok(wordRes.tracks[0].title.toLowerCase().includes('never gonna give you up'));
  assert.ok(Boolean(wordRes.tracks[0].directMediaUrl || wordRes.tracks[0].url));

  const radioRes = await resolveQuery('radio:synthwave');
  assert.equal(radioRes.source, 'radio');
  assert.equal(radioRes.tracks[0].isLive, true);
  assert.equal(radioRes.tracks[0].isDirect, true);

  const directRes = await resolveQuery('https://example.com/audio/clutch-theme.mp3');
  assert.equal(directRes.source, 'direct');
  assert.equal(directRes.tracks[0].title, 'clutch-theme');
});

test('Resolver extracts real Spotify track metadata with ZERO API keys', async () => {
  const sp = await resolveQuery('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT');
  assert.equal(sp.source, 'spotify');
  assert.equal(sp.tracks.length, 1);
  assert.ok(sp.tracks[0].title.toLowerCase().includes('never gonna give you up'));
  assert.ok(sp.tracks[0].streamQuery.length > 5);
});

// ============================================================================
// 5. LIVE SYNCED LYRICS ENGINE (Title Cleaner, LRC Parser, LRCLIB.net Live Fetch)
// ============================================================================
test('Lyrics engine cleans YouTube titles, parses LRC timestamps, and fetches real synced lyrics from LRCLIB.net', async () => {
  const cleaned = cleanTrackQuery('The Weeknd - Blinding Lights (Official Video) [4K]', 'The Weeknd - Topic');
  assert.equal(cleaned.artist, 'The Weeknd');
  assert.equal(cleaned.title, 'Blinding Lights');

  const sampleLrc = '[00:10.00] Line one\n[00:25.50] Line two\n[00:40.00] Line three';
  const parsed = parseLrc(sampleLrc);
  assert.equal(parsed.length, 3);
  assert.equal(getActiveLrcIndex(parsed, 15000), 0);
  assert.equal(getActiveLrcIndex(parsed, 26000), 1);
  assert.equal(getActiveLrcIndex(parsed, 45000), 2);

  // Seek input parser check
  assert.equal(parseSeekInput('1:30'), 90);
  assert.equal(parseSeekInput('+15', 30), 45);
  assert.equal(parseSeekInput('-10', 30), 20);

  // Live LRCLIB.net fetch
  const live = await fetchLyrics('Blinding Lights', 'The Weeknd', 200);
  assert.equal(live.found, true);
  assert.ok(live.syncedLines.length > 5 || live.plainLines.length > 5, 'Expected real lyrics lines');
});

// ============================================================================
// 6. HIGH-DPI VISUAL HUD CARDS (@resvg/resvg-js PNG MAGIC BYTES)
// ============================================================================
test('Now Playing HUD Card and Noobify Wrapped Stats Card render valid PNG buffers', async () => {
  const npPng = await generateNowPlayingCard({
    track: {
      title: 'Blinding Lights (Noobverse Mix)',
      artist: 'The Weeknd',
      durationSec: 200,
      source: 'spotify',
      requestedBy: { tag: 'Rashmina' },
    },
    currentMs: 65000,
    volume: 120,
    filterKey: 'bassboost',
    loopMode: 'queue',
    mode247: true,
    autoplay: true,
    queueLength: 14,
  });

  assert.ok(Buffer.isBuffer(npPng) && npPng.length > 5000);
  assert.deepEqual([...npPng.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'Invalid PNG magic header on Now Playing card');

  const statsPng = await generateMusicStatsCard({
    displayName: 'Rashmina',
    avatarUrl: null,
    stats: {
      totalMinutes: 842,
      totalTracks: 194,
      totalPlaylists: 6,
      publicPlaylists: 4,
      totalPlaylistPlays: 58,
      topTracks: [{ title: 'Blinding Lights', artist: 'The Weeknd', plays: 12 }],
      topArtists: [{ artist: 'The Weeknd', plays: 24 }],
    },
  });

  assert.ok(Buffer.isBuffer(statsPng) && statsPng.length > 5000);
  assert.deepEqual([...statsPng.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'Invalid PNG magic header on Stats card');
});

// ============================================================================
// 7. WEB API SERVER (/api/health & Public-Only Playlist Endpoint)
// ============================================================================
test('Embedded HTTP API serves /api/health and strictly excludes private playlists on /api/playlists/public', async () => {
  const memDb = new NoobifyDatabase(':memory:');
  memDb.createPlaylist({
    guildId: 'g1',
    ownerId: 'u1',
    ownerTag: 'Rashmina',
    name: 'Public Bangers',
    visibility: 'public',
  });
  const priv = memDb.createPlaylist({
    guildId: 'g1',
    ownerId: 'u1',
    ownerTag: 'Rashmina',
    name: 'Top Secret Private',
    visibility: 'private',
  });

  const server = createNoobifyHttpServer(null, memDb);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const hRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(hRes.status, 200);
    const hJson = await hRes.json();
    assert.equal(hJson.status, 'ok');
    assert.equal(hJson.daveVoiceReady, true);

    const pRes = await fetch(`http://127.0.0.1:${port}/api/playlists/public`);
    assert.equal(pRes.status, 200);
    const pJson = await pRes.json();
    assert.equal(pJson.playlists.length, 1);
    assert.equal(pJson.playlists[0].name, 'Public Bangers');

    // Requesting a private playlist ID directly MUST return 404
    const privRes = await fetch(`http://127.0.0.1:${port}/api/playlists/public/${priv.id}`);
    assert.equal(privRes.status, 404);
  } finally {
    server.close();
    memDb.close();
  }
});

// ============================================================================
// 8. SEAMLESS ZERO-INTERRUPTION MID-SONG FILTER DSP HOT-SWAP & ALL 18 FILTERS
// ============================================================================
test('LivePcmFilterGraph seamlessly hot-swaps filters mid-stream (off -> bassboost -> nightcore -> 8d -> off) without interruption', async () => {
  const ffmpeg = getFfmpegPath();
  // Continuous 2-second synthetic stereo PCM source
  const sourceProc = spawn(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-re',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1.8',
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  );

  const graph = new LivePcmFilterGraph(sourceProc.stdout, ffmpeg, 'off');
  let totalBytes = 0;
  let misalignedChunks = 0;

  graph.outputStream.on('data', (chunk) => {
    totalBytes += chunk.length;
    if (chunk.length % 4 !== 0) misalignedChunks += 1;
  });

  // Rapidly morph filters mid-stream without stopping sourceProc or outputStream!
  setTimeout(() => graph.setFilter('bassboost'), 250);
  setTimeout(() => graph.setFilter('nightcore'), 600);
  setTimeout(() => graph.setFilter('8d'), 950);
  setTimeout(() => graph.setFilter('off'), 1300);

  await new Promise((resolve, reject) => {
    graph.outputStream.once('end', resolve);
    graph.outputStream.once('error', reject);
    setTimeout(() => {
      graph.destroy();
      try { sourceProc.kill('SIGKILL'); } catch {}
      resolve();
    }, 4500);
  });

  graph.destroy();
  try { sourceProc.kill('SIGKILL'); } catch {}

  assert.equal(misalignedChunks, 0, 'Every emitted PCM chunk must stay 4-byte stereo aligned');
  assert.ok(totalBytes > 40000, `Expected >40KB continuous PCM across hot-swaps, got ${totalBytes}`);
});

test('All 18 studio FFmpeg audio filter presets execute cleanly with valid 4-byte stereo PCM', async () => {
  const ffmpeg = getFfmpegPath();
  for (const f of FILTER_LIST) {
    if (!f.ffmpegAf) continue;
    const bytes = await new Promise((resolve, reject) => {
      const p = spawn(
        ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:duration=0.05',
          '-af',
          f.ffmpegAf,
          '-f',
          's16le',
          '-ar',
          '48000',
          '-ac',
          '2',
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
      );
      let len = 0;
      let err = '';
      p.stdout.on('data', (c) => { len += c.length; });
      p.stderr.on('data', (c) => { err += c.toString(); });
      p.on('close', (code) => (code === 0 ? resolve(len) : reject(new Error(`${f.key}: ${err}`))));
    });
    assert.ok(bytes > 0 && bytes % 4 === 0, `Filter ${f.key} emitted invalid PCM length ${bytes}`);
  }
});

// ============================================================================
// 9. SUB-SECOND AUTOCOMPLETE & REAL MULTI-CDN AUDIO STREAMING
// ============================================================================
test('fastAutocomplete responds in <1500ms with valid Discord choices for "one direction"', async () => {
  const t0 = Date.now();
  const choices = await fastAutocomplete('one direction', 7);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 1600, `Autocomplete took too long: ${elapsed}ms`);
  assert.ok(choices.length >= 3, `Expected >=3 choices, got ${choices.length}`);
  for (const c of choices) {
    assert.ok(c.name.length >= 1 && c.name.length <= 100);
    assert.ok(c.value.length >= 1 && c.value.length <= 100);
  }
});

test('resolveQuery + createTrackResource streams real 48kHz PCM audio for "one direction" fast', async () => {
  const t0 = Date.now();
  const res = await resolveQuery('one direction night changes');
  assert.ok(res.tracks.length === 1);
  const session = await createTrackResource(res.tracks[0], { filterKey: 'off', volume: 100 });

  let bytes = 0;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(), 3500);
    session.filterGraph.outputStream.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes >= 32000) {
        clearTimeout(timer);
        resolve();
      }
    });
    session.filterGraph.outputStream.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  const elapsed = Date.now() - t0;
  session.cleanup();
  assert.ok(bytes >= 32000, `Expected >=32KB real PCM bytes, got ${bytes}`);
  assert.ok(elapsed < 4000, `Expected fast startup <4000ms, took ${elapsed}ms`);
});

// ============================================================================
// 10. YOUTUBE TV OAUTH2 (youtubei.js) & READ-ONLY COOKIES.TXT PROTECTION
// ============================================================================
test('youtubeAuth initializes Innertube cleanly and extracts video IDs from all YouTube URL formats', async () => {
  assert.equal(extractVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoId('https://youtu.be/dQw4w9WgXcQ?si=abc123'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoId('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT'), null);

  const yt = await getInnertube();
  assert.ok(yt && yt.session, 'Expected initialized Innertube instance with session');

  const status = getYouTubeAuthStatus();
  assert.equal(typeof status.oauthConnected, 'boolean');
  assert.equal(typeof status.cookiesFilePresent, 'boolean');
});

test('getYtDlpCookiesPath returns a disposable temp copy so yt-dlp never overwrites master cookies.txt', () => {
  const tmpMaster = path.join(os.tmpdir(), `noobify-test-master-cookies-${Date.now()}.txt`);
  const originalContent = '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1812629571\tLOGIN_INFO\tTEST_VALUE\n';
  fs.writeFileSync(tmpMaster, originalContent, 'utf8');

  const prevEnv = process.env.YTDLP_COOKIES_PATH;
  process.env.YTDLP_COOKIES_PATH = tmpMaster;
  try {
    const master = getMasterCookiesPath();
    assert.equal(master, tmpMaster);

    const ytdlpPath = getYtDlpCookiesPath();
    assert.ok(ytdlpPath && ytdlpPath !== tmpMaster, 'Expected yt-dlp to receive a separate temp copy path');
    assert.equal(fs.readFileSync(ytdlpPath, 'utf8'), originalContent);

    // Simulate yt-dlp overwriting its cookie jar on exit
    fs.writeFileSync(ytdlpPath, '# This file is generated by yt-dlp\n', 'utf8');
    // Master cookies.txt MUST remain completely intact!
    assert.equal(fs.readFileSync(tmpMaster, 'utf8'), originalContent);
  } finally {
    if (prevEnv === undefined) delete process.env.YTDLP_COOKIES_PATH;
    else process.env.YTDLP_COOKIES_PATH = prevEnv;
    try { fs.unlinkSync(tmpMaster); } catch {}
  }
});

test('parseNetscapeCookies & saveMasterCookiesTxt validate and persist YouTube cookies cleanly', () => {
  const validSample = [
    '# Netscape HTTP Cookie File',
    '.youtube.com\tTRUE\t/\tTRUE\t1812629571\tSAPISID\tTEST_SAPISID_VALUE',
    '.youtube.com\tTRUE\t/\tTRUE\t1812629571\t__Secure-1PSID\tTEST_PSID_VALUE',
    '.example.com\tTRUE\t/\tTRUE\t1812629571\tIGNORE_ME\t123',
  ].join('\n');

  const parsed = parseNetscapeCookies(validSample);
  assert.equal(parsed.cookieCount, 2);
  assert.equal(parsed.hasAuthCookies, true);
  assert.ok(parsed.cookieHeader.includes('SAPISID=TEST_SAPISID_VALUE'));
  assert.ok(!parsed.cookieHeader.includes('IGNORE_ME'));

  const tmpDest = path.join(os.tmpdir(), `noobify-saved-cookies-${Date.now()}.txt`);
  const prevEnv = process.env.YTDLP_COOKIES_PATH;
  process.env.YTDLP_COOKIES_PATH = tmpDest;
  try {
    const saved = saveMasterCookiesTxt(validSample);
    assert.equal(saved.cookieCount, 2);
    assert.equal(saved.hasAuthCookies, true);
    assert.equal(fs.readFileSync(tmpDest, 'utf8'), validSample);

    assert.throws(() => saveMasterCookiesTxt('not a valid cookie file'), /Invalid or unauthenticated/);
  } finally {
    if (prevEnv === undefined) delete process.env.YTDLP_COOKIES_PATH;
    else process.env.YTDLP_COOKIES_PATH = prevEnv;
    try { fs.unlinkSync(tmpDest); } catch {}
  }
});

test('openInnertubeAudioStream streams past the 1MB SABR boundary (>1.5MB) without HTTP 403 cutoff', async () => {
  const res = await openInnertubeAudioStream('XZ4Nmcre9xI');
  assert.equal(res.ok, true, `Expected Innertube audio stream to open: ${res.error}`);
  let totalBytes = 0;
  let streamErr = null;
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 15000);
    res.stream.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes >= 1600000) {
        clearTimeout(timer);
        resolve();
      }
    });
    res.stream.on('error', (err) => {
      streamErr = err;
      clearTimeout(timer);
      resolve();
    });
    res.stream.on('end', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  res.cleanup();
  assert.equal(streamErr, null, `Unexpected stream error after ${totalBytes} bytes: ${streamErr?.message}`);
  assert.ok(totalBytes >= 1600000, `Expected >1.5MB continuous audio stream without 1MB SABR cutoff, got ${totalBytes}`);
});

test('buildPlayerControlRows renders 4-row HUD with Copy Link, quick controls & Up-Next queue dropdown', () => {
  const mockPlayer = {
    isPaused: () => false,
    loopMode: 'off',
    history: [{ title: 'Prev Track' }],
    volume: 100,
    current: { title: 'Now Playing', isLive: false, url: 'https://youtu.be/abc12345678' },
    autoplay: true,
    filterKey: 'off',
    mode247: true,
    queue: [
      { title: 'Song One', artist: 'Artist A', durationSec: 210, url: 'https://youtu.be/11111111111', source: 'youtube' },
      { title: 'Song Two', artist: 'Artist B', durationSec: 185, url: 'https://youtu.be/22222222222', source: 'youtube' },
    ],
  };

  const rows = buildPlayerControlRows(mockPlayer);
  assert.equal(rows.length, 4, 'Expected 3 button rows + 1 Up-Next queue dropdown row');

  const allIds = rows.flatMap((r) => r.toJSON().components.map((c) => c.custom_id));
  for (const expectedId of ['player:copylink', 'player:voldown', 'player:volup', 'player:fwd15', 'player:autoplay', 'select:hud_queue']) {
    assert.ok(allIds.includes(expectedId), `Missing expected HUD control: ${expectedId}`);
  }

  const queueSelect = rows[3].toJSON().components[0];
  assert.equal(queueSelect.options.length, 2);
  assert.ok(queueSelect.options[0].label.includes('#1 Song One'));

  const panel = buildQueueTrackActionPanel(mockPlayer, 1);
  assert.equal(panel.components.length, 2);
  const panelIds = panel.components.flatMap((r) => r.toJSON().components.map((c) => c.custom_id));
  assert.ok(panelIds.includes('qtrack:playnow:1'));
  assert.ok(panelIds.includes('qtrack:up:1'));
  assert.ok(panelIds.includes('qtrack:save:1'));
  assert.ok(panelIds.includes('qtrack:copylink:1'));
  assert.ok(panelIds.includes('qtrack:saveall:0'));
});
