import { EmbedBuilder } from 'discord.js';
import { BRAND } from '../config/constants.js';

const MOD_ALERT_GUILD_ID = '1301383991861055498';
const MOD_ALERT_CHANNEL_ID = '1408672456645804152';
const MOD_ALERT_USERNAME = 'babyshark6669';

let clientRef = null;
let alertSentForCurrentCookies = false;
let cachedMention = null;

export function initCookieAlert(client) {
  clientRef = client;
}

/**
 * Resets the deduplication guard whenever fresh cookies are uploaded via /setup yt-cookies.
 */
export function resetCookieAlert() {
  alertSentForCurrentCookies = false;
}

async function resolveOwnerMention() {
  if (cachedMention) return cachedMention;
  if (!clientRef) return `@${MOD_ALERT_USERNAME}`;

  try {
    const guild = await clientRef.guilds.fetch(MOD_ALERT_GUILD_ID).catch(() => null);
    if (guild) {
      const target = MOD_ALERT_USERNAME.toLowerCase();
      let member = guild.members.cache.find(
        (m) => m.user.username.toLowerCase() === target || m.displayName.toLowerCase() === target
      );
      if (!member) {
        const results = await guild.members.search({ query: MOD_ALERT_USERNAME, limit: 5 }).catch(() => null);
        member = results?.find(
          (m) => m.user.username.toLowerCase() === target || m.displayName.toLowerCase() === target
        ) || results?.first();
      }
      if (member) {
        cachedMention = `<@${member.id}>`;
        return cachedMention;
      }
    }
  } catch {
    // fallback to plain handle
  }
  return `@${MOD_ALERT_USERNAME}`;
}

/**
 * Sends ONE push-notification alert to #moderation mentioning babyshark6669
 * when YouTube flags/expires Oracle Cloud cookies, letting them know Noobify
 * switched to SoundCloud / JioSaavn fallback until /setup yt-cookies is uploaded.
 */
export async function notifyCookiesExpired({ trackTitle = '', fallbackProvider = null } = {}) {
  if (alertSentForCurrentCookies || !clientRef) return false;
  alertSentForCurrentCookies = true;

  try {
    const channel = await clientRef.channels.fetch(MOD_ALERT_CHANNEL_ID).catch(() => null);
    if (!channel || !channel.isTextBased()) return false;

    const mention = await resolveOwnerMention();
    const fallbackNote = fallbackProvider
      ? `✅ **Auto-Fallback Active:** Playing via **${fallbackProvider}** for now until fresh YouTube cookies are uploaded.`
      : `🔄 **Auto-Fallback Active:** Noobify will automatically use **SoundCloud / JioSaavn 320kbps** for songs until fresh YouTube cookies are uploaded.`;

    const embed = new EmbedBuilder()
      .setColor(BRAND.COLORS.WARNING)
      .setTitle('🍪 YouTube Cookies Need Refresh')
      .setDescription(
        `YouTube flagged the Oracle Cloud session${trackTitle ? ` while playing **${trackTitle.slice(0, 80)}**` : ''}.\n\n` +
          `${fallbackNote}\n\n` +
          `**How to refresh in 15 seconds:**\n` +
          `1. Open an **Incognito** tab → sign in with your secondary Google account → open \`https://www.youtube.com/robots.txt\`\n` +
          `2. Export \`cookies.txt\` and **close the Incognito window immediately**\n` +
          `3. Upload it right here in Discord with **\`/setup yt-cookies\`** (private & hot-reloads instantly!)`
      )
      .setFooter({ text: 'Noobify 24/7 Watchdog • You will only be pinged once per expiry' })
      .setTimestamp();

    await channel.send({
      content: `${mention} ⚠️ **Noobify YouTube cookies expired!**`,
      embeds: [embed],
    });
    return true;
  } catch (err) {
    console.error('[CookieAlert] Failed to send moderation alert:', err?.message || err);
    return false;
  }
}
