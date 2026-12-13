import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EmbedBuilder } from 'discord.js';
import { BRAND } from '../config/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATE_FILE = path.resolve(__dirname, '../../data/cookie-alert.json');

const MOD_CHANNEL_ID = process.env.MOD_CHANNEL_ID || '1408672456645804152';
const MOD_USERNAME = (process.env.MOD_ALERT_USERNAME || 'babyshark6669').toLowerCase();
const COOLDOWN_MS = 6 * 60 * 60 * 1000;

let client = null;
let state = { lastAlertAt: 0, userId: process.env.MOD_ALERT_USER_ID || null };

try {
  state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) };
} catch {
  // first run
}

function saveState() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export function setCookieAlertClient(c) {
  client = c;
}

/** Called when fresh cookies are uploaded so the next expiry alerts immediately. */
export function resetCookieAlert() {
  state.lastAlertAt = 0;
  saveState();
}

async function resolveModUserId() {
  if (state.userId) return state.userId;
  if (!client) return null;
  for (const guild of client.guilds.cache.values()) {
    try {
      const found = await guild.members.search({ query: MOD_USERNAME, limit: 5 });
      const m = found.find((x) => x.user.username.toLowerCase() === MOD_USERNAME);
      if (m) {
        state.userId = m.user.id;
        saveState();
        return state.userId;
      }
    } catch {
      // try next guild
    }
  }
  return null;
}

/**
 * Pings the moderator in the mod channel (once per cooldown) when YouTube cookies have expired.
 */
export async function notifyCookiesExpired() {
  if (!client || Date.now() - state.lastAlertAt < COOLDOWN_MS) return;
  state.lastAlertAt = Date.now();
  saveState();

  try {
    const channel = await client.channels.fetch(MOD_CHANNEL_ID).catch(() => null);
    if (!channel?.isTextBased()) return;
    const userId = await resolveModUserId();

    const embed = new EmbedBuilder()
      .setColor(BRAND.COLORS.WARNING)
      .setTitle('🍪 YouTube cookies expired')
      .setDescription(
        'YouTube is asking Noobify to sign in, so YouTube-only tracks cannot play.\n\n' +
          '**Meanwhile:** Noobify is automatically using SoundCloud / studio sources for exact-match songs, ' +
          'and Spotify links & radio keep working.\n\n' +
          '**Fix (≈30s):**\n' +
          '1. Incognito window → sign in to youtube.com → open `youtube.com/robots.txt`\n' +
          '2. Export cookies as `cookies.txt`, close the window\n' +
          '3. Run `/setup yt-cookies` and attach the file'
      )
      .setFooter({ text: 'Noobify • next alert in 6h unless cookies are updated' })
      .setTimestamp();

    await channel.send({
      content: userId ? `<@${userId}> cookies need a refresh!` : `@${MOD_USERNAME} cookies need a refresh!`,
      embeds: [embed],
      allowedMentions: userId ? { users: [userId] } : { parse: [] },
    });
  } catch (err) {
    console.error('[CookieAlert] Failed to notify moderator:', err.message);
  }
}
