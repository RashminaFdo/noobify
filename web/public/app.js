const COMMANDS = [
  { name: '/play <link or word>', cat: 'Playback', desc: 'Play ANY link (YouTube, YT Mix, Spotify, Apple Music, Deezer, SoundCloud, Twitch, Direct MP3) or ANY word with live autocomplete.' },
  { name: '/search <word>', cat: 'Playback', desc: 'Interactive top-10 search picker with song durations and artists.' },
  { name: '/radio <station>', cat: 'Playback', desc: 'Stream 10 built-in 100% free 24/7 radio stations (Lofi, Cyber Synthwave, Valorant Phonk, Gaming EDM, Jazz & more).' },
  { name: '/nowplaying', cat: 'Playback', desc: 'Render the custom high-DPI Cyber-Neon HUD card + 2-row interactive controller.' },
  { name: '/pause · /resume · /skip · /previous · /stop · /replay', cat: 'Playback', desc: 'Full transport controls including playback history back-step and jump-to-track.' },
  { name: '/playlist import <link> <name> <public|private>', cat: 'Playlists', desc: 'Import a YouTube Mix, YT Playlist, Spotify Playlist/Album, Apple/Deezer/SoundCloud link & rename it anything!' },
  { name: '/playlist create <name> <public|private>', cat: 'Playlists', desc: 'Create a custom Public (shared/collaborative) or Private (owner-only) playlist.' },
  { name: '/playlist list · /playlist view · /playlist play', cat: 'Playlists', desc: 'Browse all Noobverse public playlists or your private vault and play/shuffle instantly.' },
  { name: '/playlist add · /playlist addcurrent · /playlist savequeue', cat: 'Playlists', desc: 'Add single songs, the currently playing track, or the entire server queue into any accessible playlist.' },
  { name: '/playlist rename · visibility · clone · remove · delete', cat: 'Playlists', desc: 'Rename your playlists anytime, toggle Public/Private, fork public playlists, or curate tracks.' },
  { name: '/like', cat: 'Playlists', desc: 'One-command quick save of the currently playing song to your personal ❤️ Liked Songs.' },
  { name: '/247 [on|off|status] [fallback_playlist]', cat: '24/7 & Audio', desc: 'Stay in the Discord call 24/7 even when everyone leaves + auto-rejoin on restart + optional idle playlist.' },
  { name: '/lyrics [live|full] [query]', cat: '24/7 & Audio', desc: 'Real-Time Auto-Scrolling Synced Karaoke Lyrics powered by LRCLIB.net (synced to seek & tempo filters!).' },
  { name: '/filter <18 presets>', cat: '24/7 & Audio', desc: 'Apply Bass Boost, Nightcore, Vaporwave, 8D Surround, Karaoke Vocal Cut, Phonk, Lo-Fi & more live mid-song.' },
  { name: '/volume <0-200> · /seek <1:30|+15|-15>', cat: '24/7 & Audio', desc: 'Free 200% logarithmic volume boost and precision timestamp jumping.' },
  { name: '/queue · /shuffle · /loop · /autoplay · /queueops', cat: 'Queue', desc: 'Interactive paginated queue, Smart Infinite Mix Autoplay, plus move, swap, dedupe, reverse & clear.' },
  { name: '/musicstats [@member] · /leaderboard', cat: 'Social', desc: 'High-DPI Noobify Wrapped DJ Profile Card with listening minutes, top tracks, DJ tier & Noobverse roasts.' },
  { name: '/grab · /sleeptimer · /session <save|resume|list>', cat: 'Social', desc: 'DM the current song card, set a late-night sleep timer, or bookmark an entire queue + timestamp to resume later.' },
  { name: '/setup request-channel · dj-role · vote-skip', cat: 'Admin', desc: 'Create a zero-command #noobify-requests hub, configure optional DJ roles, and toggle fair Vote-Skip.' },
];

const SHOWCASE_PLAYLISTS = [
  {
    name: 'Noobverse Clutch Phonk & Aim Lab',
    owner_tag: 'Rashmina',
    visibility: 'public',
    collaborative: 1,
    track_count: 34,
    play_count: 142,
    likes_count: 28,
    description: 'High-energy drift phonk & Valorant montage anthems imported from YouTube Mix.',
  },
  {
    name: 'Late Night Lofi & Coding Chill',
    owner_tag: 'Noobverse',
    visibility: 'public',
    collaborative: 1,
    track_count: 48,
    play_count: 215,
    likes_count: 41,
    description: '24/7 fallback chillhop beats for late-night Discord calls and study sessions.',
  },
  {
    name: 'Spotify Viral Gaming Mix 2026',
    owner_tag: 'Noobverse',
    visibility: 'public',
    collaborative: 1,
    track_count: 50,
    play_count: 96,
    likes_count: 19,
    description: 'Imported directly from Spotify with zero API keys — open for anyone to add bangers!',
  },
];

const LAB_FILTERS = [
  { key: 'off', label: '⚪ Off (Studio)', rate: 1.0, bass: 0, lowpass: 18000, pan: false },
  { key: 'bassboost', label: '🔊 Bass Boost', rate: 1.0, bass: 14, lowpass: 18000, pan: false },
  { key: 'nightcore', label: '⚡ Nightcore (1.25x)', rate: 1.25, bass: 2, lowpass: 18000, pan: false },
  { key: 'vaporwave', label: '🌌 Vaporwave (0.85x)', rate: 0.85, bass: 5, lowpass: 6500, pan: false },
  { key: '8d', label: '🎧 8D Surround', rate: 1.0, bass: 4, lowpass: 18000, pan: true },
  { key: 'lofi', label: '☕ Lo-Fi Vinyl', rate: 0.96, bass: 6, lowpass: 2400, pan: false },
  { key: 'phonk', label: '🔥 Phonk Punch', rate: 1.05, bass: 16, lowpass: 12000, pan: false },
  { key: 'speed2x', label: '⏩ 2x Turbo', rate: 1.5, bass: 0, lowpass: 18000, pan: false },
];

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 2600);
}

// ============================================================================
// COMMAND ENCYCLOPEDIA
// ============================================================================
let activeCat = 'All';
const categories = ['All', ...new Set(COMMANDS.map((c) => c.cat))];

function renderCommands() {
  const q = document.getElementById('cmdSearch').value.trim().toLowerCase();
  const list = document.getElementById('cmdList');
  const filtered = COMMANDS.filter((c) => {
    const matchCat = activeCat === 'All' || c.cat === activeCat;
    const matchQ = !q || c.name.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  list.innerHTML = filtered
    .map(
      (c) => `
      <div class="cmd-item">
        <span class="cmd-cat">${c.cat}</span>
        <div class="cmd-name">${c.name}</div>
        <div class="cmd-desc">${c.desc}</div>
      </div>`
    )
    .join('');
}

const tabsEl = document.getElementById('cmdTabs');
categories.forEach((cat) => {
  const btn = document.createElement('button');
  btn.className = `cmd-tab ${cat === activeCat ? 'active' : ''}`;
  btn.textContent = cat;
  btn.onclick = () => {
    activeCat = cat;
    document.querySelectorAll('.cmd-tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    renderCommands();
  };
  tabsEl.appendChild(btn);
});
document.getElementById('cmdSearch').addEventListener('input', renderCommands);
renderCommands();

// ============================================================================
// PUBLIC PLAYLIST EXPLORER + LIVE BOT CONNECTOR
// ============================================================================
function renderPlaylists(playlists, isLive = false) {
  const grid = document.getElementById('playlistGrid');
  const items = playlists.length > 0 ? playlists : SHOWCASE_PLAYLISTS;
  grid.innerHTML = items
    .map((p) => {
      const cmd = `/playlist play playlist:${p.name}`;
      return `
      <div class="pl-card">
        <div class="pl-meta">
          <span>🌐 PUBLIC ${p.collaborative ? '• 🤝 COLLAB' : ''}</span>
          <span>${isLive ? '🟢 LIVE' : '✨ DEMO'}</span>
        </div>
        <h3>💿 ${p.name}</h3>
        <p class="pl-desc">${p.description || `Curated by ${p.owner_tag}`}</p>
        <div style="font-size:0.84rem;color:#93a4bd;">
          👤 <strong>${p.owner_tag}</strong> • 🎵 ${p.track_count} tracks • ▶️ ${p.play_count} plays • ❤️ ${p.likes_count}
        </div>
        <div class="pl-cmd">
          <span>${cmd}</span>
          <button class="copy-btn" data-cmd="${cmd.replace(/"/g, '&quot;')}">Copy</button>
        </div>
      </div>`;
    })
    .join('');

  grid.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.onclick = () => {
      navigator.clipboard?.writeText(btn.dataset.cmd);
      showToast(`Copied: ${btn.dataset.cmd}`);
    };
  });
}

async function connectLiveBot(baseUrl) {
  const clean = (baseUrl || '').replace(/\/+$/, '');
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const npBox = document.getElementById('liveNowPlayingBox');

  try {
    const [healthRes, plRes, statusRes] = await Promise.all([
      fetch(`${clean}/api/health`),
      fetch(`${clean}/api/playlists/public`),
      fetch(`${clean}/api/status`),
    ]);
    if (!healthRes.ok) throw new Error('Health endpoint unreachable');
    const health = await healthRes.json();
    const plData = await plRes.json();
    const stData = await statusRes.json();

    statusDot.className = 'status-dot online';
    statusText.textContent = `Online: ${health.bot} • ${health.guilds} server(s) • ${health.activePlayers} active VC`;

    if (stData.players?.length > 0 && stData.players[0].current) {
      const p = stData.players[0];
      npBox.classList.remove('hidden');
      npBox.innerHTML = `
        <div>
          <div style="font-size:0.78rem;color:#00f0ff;font-weight:800;">NOW PLAYING IN NOOBVERSE</div>
          <div style="font-size:1.1rem;font-weight:700;">🎵 ${p.current.title}</div>
          <div style="font-size:0.86rem;color:#93a4bd;">${p.current.artist || 'Live Stream'} • FX: ${p.filter.toUpperCase()} • Vol ${p.volume}% • 24/7: ${p.mode247 ? 'ON' : 'OFF'}</div>
        </div>
        <span style="font-weight:700;color:#ff00e5;">${p.queueCount} in queue</span>
      `;
    } else {
      npBox.classList.add('hidden');
    }

    renderPlaylists(plData.playlists || [], true);
    if (clean) localStorage.setItem('noobify_api_url', clean);
    showToast('Connected to live Noobify Bot API!');
  } catch {
    statusDot.className = 'status-dot offline';
    statusText.textContent = 'Showcase Mode (Connect your local/Oracle bot URL anytime)';
    npBox.classList.add('hidden');
    renderPlaylists(SHOWCASE_PLAYLISTS, false);
  }
}

document.getElementById('connectApiBtn').onclick = () => {
  const val = document.getElementById('apiUrlInput').value.trim();
  connectLiveBot(val);
};

// Auto-connect if hosted directly by the bot server OR saved in localStorage
const savedApi = new URLSearchParams(location.search).get('api') || localStorage.getItem('noobify_api_url') || '';
if (savedApi) document.getElementById('apiUrlInput').value = savedApi;
connectLiveBot(savedApi || (location.port === '3080' ? '' : ''));

// ============================================================================
// INTERACTIVE WEB AUDIO API SYNTH & LIVE FILTER LAB
// ============================================================================
let audioCtx = null;
let playingLab = false;
let stepTimer = null;
let panTimer = null;
let activeLabFilter = LAB_FILTERS[0];
let bassNode, lowpassNode, pannerNode, analyserNode;

const filterPillsEl = document.getElementById('filterPills');
LAB_FILTERS.forEach((f) => {
  const b = document.createElement('button');
  b.className = `filter-pill ${f.key === 'off' ? 'active' : ''}`;
  b.textContent = f.label;
  b.onclick = () => {
    activeLabFilter = f;
    document.querySelectorAll('.filter-pill').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    document.getElementById('labActiveFilter').textContent = f.label;
    applyLabFilterParams();
  };
  filterPillsEl.appendChild(b);
});

function applyLabFilterParams() {
  if (!audioCtx) return;
  bassNode.gain.setTargetAtTime(activeLabFilter.bass, audioCtx.currentTime, 0.05);
  lowpassNode.frequency.setTargetAtTime(activeLabFilter.lowpass, audioCtx.currentTime, 0.05);
  if (!activeLabFilter.pan && pannerNode) {
    pannerNode.pan.setTargetAtTime(0, audioCtx.currentTime, 0.05);
  }
}

function triggerSynthStep(step) {
  if (!audioCtx) return;
  const now = audioCtx.currentTime;
  const notes = [110, 130.81, 146.83, 164.81, 196, 164.81, 146.83, 130.81];
  const freq = notes[step % notes.length] * activeLabFilter.rate;

  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = step % 2 === 0 ? 'sawtooth' : 'triangle';
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.18, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
  osc.connect(gain);
  gain.connect(bassNode);
  osc.start(now);
  osc.stop(now + 0.25);

  if (step % 2 === 0) {
    const kick = audioCtx.createOscillator();
    const kGain = audioCtx.createGain();
    kick.frequency.setValueAtTime(135 * activeLabFilter.rate, now);
    kick.frequency.exponentialRampToValueAtTime(38, now + 0.14);
    kGain.gain.setValueAtTime(0.32, now);
    kGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    kick.connect(kGain);
    kGain.connect(bassNode);
    kick.start(now);
    kick.stop(now + 0.17);
  }
}

function drawEq() {
  const canvas = document.getElementById('eqCanvas');
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const barCount = 44;
  const barW = canvas.width / barCount;
  const data = new Uint8Array(barCount);
  if (analyserNode && playingLab) {
    analyserNode.getByteFrequencyData(data);
  } else {
    const t = Date.now() / 420;
    for (let i = 0; i < barCount; i++) {
      data[i] = Math.round(35 + 28 * Math.sin(t + i * 0.4));
    }
  }

  for (let i = 0; i < barCount; i++) {
    const h = Math.max(6, (data[i] / 255) * (canvas.height - 16));
    const grad = ctx.createLinearGradient(0, canvas.height, 0, canvas.height - h);
    grad.addColorStop(0, '#00f0ff');
    grad.addColorStop(1, '#ff00e5');
    ctx.fillStyle = grad;
    ctx.fillRect(i * barW + 3, canvas.height - h - 6, barW - 6, h);
  }
  requestAnimationFrame(drawEq);
}
drawEq();

document.getElementById('labPlayBtn').onclick = () => {
  const btn = document.getElementById('labPlayBtn');
  if (playingLab) {
    playingLab = false;
    clearInterval(stepTimer);
    clearInterval(panTimer);
    btn.textContent = '▶ Play Cyber Synth Loop';
    return;
  }

  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    bassNode = audioCtx.createBiquadFilter();
    bassNode.type = 'lowshelf';
    bassNode.frequency.value = 140;

    lowpassNode = audioCtx.createBiquadFilter();
    lowpassNode.type = 'lowpass';
    lowpassNode.frequency.value = 18000;

    pannerNode = audioCtx.createStereoPanner();
    analyserNode = audioCtx.createAnalyser();
    analyserNode.fftSize = 128;

    bassNode.connect(lowpassNode);
    lowpassNode.connect(pannerNode);
    pannerNode.connect(analyserNode);
    analyserNode.connect(audioCtx.destination);
  }

  if (audioCtx.state === 'suspended') audioCtx.resume();
  applyLabFilterParams();
  playingLab = true;
  btn.textContent = '⏹ Stop Synth Loop';

  let step = 0;
  let panPhase = 0;
  const runStep = () => {
    if (!playingLab) return;
    triggerSynthStep(step++);
    stepTimer = setTimeout(runStep, Math.round(260 / activeLabFilter.rate));
  };
  runStep();

  panTimer = setInterval(() => {
    if (activeLabFilter.pan && pannerNode && audioCtx) {
      panPhase += 0.14;
      pannerNode.pan.setTargetAtTime(Math.sin(panPhase) * 0.9, audioCtx.currentTime, 0.05);
    }
  }, 60);
};

// ============================================================================
// INVITE BUTTON & MODAL (Pre-wired with Official Noobify Application ID)
// ============================================================================
const DEFAULT_CLIENT_ID = '1581256543414788128';
const NOOBVERSE_GUILD_ID = '1301383991861055498';
const modal = document.getElementById('inviteModal');
const clientIdInput = document.getElementById('clientIdInput');
if (clientIdInput) clientIdInput.value = DEFAULT_CLIENT_ID;

document.getElementById('inviteBtn').onclick = () => {
  const url = `https://discord.com/oauth2/authorize?client_id=${DEFAULT_CLIENT_ID}&permissions=36703232&scope=bot%20applications.commands&guild_id=${NOOBVERSE_GUILD_ID}`;
  window.open(url, '_blank', 'noopener');
};
document.getElementById('closeInviteModalBtn').onclick = () => modal.classList.add('hidden');
document.getElementById('openInviteUrlBtn').onclick = () => {
  const cid = (clientIdInput?.value || DEFAULT_CLIENT_ID).trim();
  if (!/^\d{17,21}$/.test(cid)) {
    showToast('Please enter a valid Discord Application Client ID.');
    return;
  }
  const url = `https://discord.com/oauth2/authorize?client_id=${cid}&permissions=36703232&scope=bot%20applications.commands`;
  window.open(url, '_blank', 'noopener');
};
