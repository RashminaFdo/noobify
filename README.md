<p align="center">
  <img src="src/assets/noobify-logo.jpg" alt="Noobify — Noobverse Music" width="260" />
</p>

<h1 align="center">🎧 Noobify — 100% Free Discord Music Bot for Noobverse</h1>

<p align="center">
  <strong>Every "paid/VIP" Discord music bot feature — built from scratch for $0 forever.</strong><br/>
  Public &amp; Private Playlists • YouTube Mixes &amp; Spotify (Zero API Keys) • 24/7 Voice Mode • Live Synced Karaoke Lyrics • 18 Studio FFmpeg Filters • Cyber-Neon Visual HUD Cards
</p>

---

## ✨ Features (All 100% Cost-Free)

- **🌐 Play From ANY Link or Word (`/play`, `/search`, `/radio`):**
  - YouTube videos, YouTube Music, **YouTube Mixes (`RD...`)**, & YouTube Playlists
  - **Spotify** tracks, albums, playlists, artists, & `spotify.link` short URLs (**Zero Spotify API key needed!**)
  - **Apple Music** & **Deezer** tracks/albums/playlists
  - **SoundCloud**, **Bandcamp**, **Twitch**, **TikTok**, **Vimeo**, **Reddit**, Direct `.mp3`/`.flac`/`.ogg`/Discord attachments
  - **10 Built-In 24/7 Free Live Radio Stations** (Lofi, Cyber Synthwave, Chillsynth, Gaming EDM, Valorant Phonk, SomaFM, Pop, Rock, Jazz)
  - Live **Slash Command Autocomplete** as you type!
- **💿 Public & Private Shared Playlists (`/playlist` & `➕ Save to Playlist` Button):**
  - **🌐 Public Playlists:** Shared across the entire Noobverse community! Anyone can browse `/playlist list`, inspect, play, shuffle, like, clone, or add songs (when Collaborative mode is enabled).
  - **🔒 Private Playlists:** Strictly locked to the owner — hidden from all other members in lists, autocomplete, views, and the Web API.
  - **Import & Custom Rename Anything:** Paste any YouTube Mix, YouTube Playlist, Spotify Playlist/Album, Apple Music, Deezer, or SoundCloud link via `/playlist import` and name it whatever you want!
  - **1-Click Save Currently Playing Song:** Click `➕ Save to Playlist` right on the Now Playing HUD (or `/playlist addcurrent` / `/like`) to add the current song to your ❤️ Liked Songs, any of your playlists, any public collaborative playlist, or create a brand-new playlist via popup modal!
- **🌙 True 24/7 Stay-In-Call Mode (`/247`):**
  - Stays in the Discord voice call even after everyone leaves.
  - Persisted in SQLite — **automatically rejoins** its configured voice channel after bot restarts and can optionally play a gentle fallback background playlist!
- **🎤 Real-Time Live Synced Karaoke Lyrics (`/lyrics mode:live`):**
  - Powered by free `LRCLIB.net` synced LRC timestamps (`[mm:ss.xx]`).
  - Auto-updates live in Discord synchronized to actual audio playback (even accounting for `/seek` and tempo-shifting filters like Nightcore & Vaporwave!).
- **🎛️ 18 Real-Time Studio FFmpeg Audio Filters (`/filter`):**
  - Bass Boost, Extreme Sub-Bass, Nightcore, Vaporwave (Slowed + Reverb), 8D Rotating Surround, Karaoke Vocal Cut, Lo-Fi Vinyl, Phonk Punch, Crystal Treble, Concert Hall Echo, 3D Wide Stereo, Dynamic Normalizer, 2x Turbo, 0.75x Chill, Party EQ, Acoustic Focus, Deep Sub-Rumble — applied **mid-song without losing your timestamp**!
- **🎨 High-DPI Cyber-Neon Visual Cards (`@resvg/resvg-js`):**
  - Custom **Now Playing HUD Card** with album art, vinyl disc accent, neon progress bar, and active filter/24-7 badges.
  - Shareable **Noobify Wrapped** (`/musicstats`) DJ Profile Card with listening minutes, DJ rank tier, top tracks/artists, and playful Noobverse roasts!
- **🔐 Future-Proof 2026 Discord Voice (DAVE E2EE):**
  - Powered by `@discordjs/voice` v0.19+ and `@snazzah/davey` (MLS end-to-end voice encryption).
  - Built-in `node:sqlite` (Node 24) — zero external database servers or C++ build failures.
  - Auto-bootstraps `ffmpeg-static` and standalone `yt-dlp` (`--js-runtimes node`) automatically!

---

## 🚀 Quick Start (Local Windows / Mac / Linux)

```bash
# 1. Install dependencies
npm install

# 2. Run the interactive setup wizard (writes .env & deploys slash commands to Noobverse!)
npm run setup

# 3. Start Noobify + Live Web Dashboard (http://localhost:3080)
npm start
```

Or on Windows, simply double-click `scripts/start-windows.bat`!

---

## ☁️ 24/7 Free Hosting (Oracle Cloud Always Free Ubuntu 24.04 + PM2)

Just like `noobverse-valorant-bot`, Noobify runs 24/7 for **$0/month** on Oracle Cloud Always Free:

```bash
git clone https://github.com/RashminaFdo/noobify.git
cd noobify
chmod +x scripts/oracle-setup.sh
./scripts/oracle-setup.sh
```

Or run via Docker:

```bash
cp .env.example .env
# Edit .env with DISCORD_TOKEN and DISCORD_CLIENT_ID
docker compose up -d --build
```

---

## 🧪 Run Automated Test Suite

```bash
npm test
```

---

<p align="center">
  Built with 💜 for <strong>Noobverse</strong> by <a href="https://rashmina.dev">Rashmina Fernando</a>
</p>
