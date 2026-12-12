import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AttachmentBuilder, Client, EmbedBuilder, Events, GatewayIntentBits } from 'discord.js';
import { BRAND } from '../src/config/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const LOGO_PATH = path.join(ROOT, 'src/assets/noobify-logo.jpg');
const DATA_DIR = path.join(ROOT, 'data');
const LAST_VERSION_FILE = path.join(DATA_DIR, 'last-announced-version.txt');
const TARGET_CHANNEL_ID = process.env.ANNOUNCE_CHANNEL_ID || '1408669611066523708';

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error('Missing DISCORD_TOKEN in .env');
  process.exit(1);
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, async () => {
  try {
    const channel = await client.channels.fetch(TARGET_CHANNEL_ID);
    if (!channel || !channel.isTextBased()) {
      throw new Error(`Channel ${TARGET_CHANNEL_ID} not found or not text-based.`);
    }

    const logoAttachment = new AttachmentBuilder(LOGO_PATH, { name: 'noobify-logo.jpg' });

    const launchEmbed = new EmbedBuilder()
      .setColor(BRAND.COLORS.CYAN)
      .setTitle('🚀 Meet Noobify v1.0.0 — Noobverse’s Official 100% Free Music Bot!')
      .setThumbnail('attachment://noobify-logo.jpg')
      .setDescription(
        'Say goodbye to paywalled Discord music bots! **Noobify** is custom-built exclusively for **Noobverse** with **every premium/VIP feature unlocked for $0 forever** — 24/7 voice mode, Public & Private shared playlists, YouTube Mix & Spotify imports, Real-Time Live Synced Karaoke Lyrics, 18 Studio FFmpeg Audio Filters, and Cyber-Neon HUD cards!'
      )
      .addFields({
        name: '🌐 Web Portal & Interactive Filter Lab',
        value: '👉 **[noobify-gules.vercel.app](https://noobify-gules.vercel.app)** — preview filters live, browse commands & explore public playlists!',
        inline: false,
      });

    const guideEmbed = new EmbedBuilder()
      .setColor(BRAND.COLORS.MAGENTA)
      .setTitle('📖 First-Time Instruction Guide — How to Use Noobify')
      .setDescription('Join any voice channel and try these right away:')
      .addFields(
        {
          name: '1️⃣ Play From ANY Link or Word',
          value:
            '• `/play query:<song, artist, or URL>` — Just start typing for **live autocomplete**, or paste **YouTube**, **YouTube Mix (`RD...`)**, **Spotify** tracks/albums/playlists, **Apple Music**, **Deezer**, **SoundCloud**, **Twitch**, or direct `.mp3` links!\n' +
            '• `/search query:<word>` — Pick from the top 10 results in a dropdown.\n' +
            '• `/radio station:<pick>` — Tune into **10 built-in 24/7 radio stations** (Lofi, Cyber Synthwave, Valorant Phonk, Gaming EDM, Jazz & more).',
          inline: false,
        },
        {
          name: '2️⃣ Public & Private Shared Playlists',
          value:
            '• **Import & Rename Anything:** `/playlist import link:<YouTube Mix or Spotify Playlist> name:<Any Name> visibility:<Public|Private>` — Turn any mix or playlist into your own named Noobverse playlist!\n' +
            '• **🌐 Public vs 🔒 Private:** **Public** playlists can be browsed (`/playlist list`), played (`/playlist play`), liked, cloned, and collaborated on by every Noobverse member. **Private** playlists are strictly visible & playable **only by you**!\n' +
            '• **Save Songs While Listening:** Click the **`➕ Save to Playlist`** button right under the Now Playing HUD (or run `/playlist addcurrent` or `/like`) to add the current song to your ❤️ **Liked Songs**, any of your playlists, any public collaborative playlist, or create a brand-new playlist on the spot!\n' +
            '• Also try: `/playlist create`, `/playlist add`, `/playlist savequeue`, `/playlist rename`, `/playlist visibility`, `/playlist clone`.',
          inline: false,
        },
        {
          name: '3️⃣ Free 24/7 Mode, Live Karaoke Lyrics & 18 Studio Filters',
          value:
            '• **🌙 24/7 Mode:** `/247 mode:on [fallback_playlist]` (or tap `🌙 24/7`) — Noobify stays in the voice call even when everyone leaves and auto-rejoins after restarts!\n' +
            '• **🎤 Live Synced Karaoke Lyrics:** `/lyrics mode:live` (or tap `🎤 Live Lyrics`) — Auto-scrolling real-time synced lyrics highlighting the exact line being sung!\n' +
            '• **🎛️ 18 Real-Time Audio Filters:** `/filter` (or tap `🎛️ Filters`) — Bass Boost, Extreme Sub-Bass, Nightcore, Vaporwave, 8D Rotating Surround, Karaoke Vocal Cut, Phonk Punch, Lo-Fi Vinyl, 2x Speed & more — applied **mid-song without losing your timestamp**!\n' +
            '• **Controls:** `/volume <0-200>`, `/seek <1:30|+15|-15>`, `/loop`, `/autoplay`, `/shuffle`, `/queue`, `/queueops`.',
          inline: false,
        },
        {
          name: '4️⃣ Social, Stats & Zero-Command Hub',
          value:
            '• `/musicstats [@member]` — Generate your shareable **Noobify Wrapped** DJ Dossier Card with listening minutes, DJ rank tier & Noobverse roasts!\n' +
            '• `/leaderboard` · `/grab` (DM current song) · `/session save/resume` (bookmark a whole queue & timestamp) · `/sleeptimer`\n' +
            '• **Admins:** Run `/setup request-channel` to create a zero-command `#noobify-requests` channel where members just drop links or song names!\n' +
            '• Run `/help` anytime for the full command list.',
          inline: false,
        },
        {
          name: '👨‍💻 Developed By',
          value: `**${BRAND.AUTHOR}** • 🌐 **[rashmina.dev](${BRAND.WEBSITE})**\n*Future Noobify updates will be announced right here in <#${TARGET_CHANNEL_ID}>!*`,
          inline: false,
        }
      )
      .setFooter({ text: `Noobify v1.0.0 • Built for Noobverse by ${BRAND.AUTHOR} (rashmina.dev)` })
      .setTimestamp();

    await channel.send({
      embeds: [launchEmbed, guideEmbed],
      files: [logoAttachment],
    });

    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(LAST_VERSION_FILE, '1.0.0', 'utf8');

    console.log(`[Noobify] Sent Launch Announcement + First-Time Instruction Guide to #${channel.name} (${TARGET_CHANNEL_ID})!`);
  } catch (err) {
    console.error('[Noobify] Failed to send welcome guide:', err);
    process.exitCode = 1;
  } finally {
    client.destroy();
  }
});

client.login(token);
