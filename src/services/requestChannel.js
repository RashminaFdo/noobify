import { EmbedBuilder } from 'discord.js';
import { BRAND } from '../config/constants.js';
import { db } from './database.js';
import { resolveQuery } from './resolver.js';
import { buildNowPlayingPayload, buildPlayerControlRows } from '../utils/embeds.js';
import { formatDuration, truncate } from '../utils/time.js';
import { isNoobifyLocked } from '../utils/noobguardCheck.js';

export function buildIdleRequestBanner() {
  return {
    embeds: [
      new EmbedBuilder()
        .setColor(BRAND.COLORS.CYAN)
        .setTitle('🎧 Noobify Music Request Hub — Noobverse')
        .setDescription(
          'Just **type ANY song name, artist, lyrics, or paste ANY link** right here — no slash commands needed!\n\n' +
            '✅ **Supported:** YouTube, YouTube Mixes (`RD...`), Spotify Tracks/Playlists/Albums, Apple Music, Deezer, SoundCloud, Bandcamp, Twitch, Direct MP3, or any word!\n' +
            '✅ **100% Free:** 24/7 Mode, Public & Private Playlists, Live Synced Lyrics & 18 Studio Filters!'
        )
        .setFooter({ text: 'Join a voice channel & drop a song below • Noobify' }),
    ],
    components: [],
    files: [],
  };
}

export async function refreshRequestChannelBanner(client, player) {
  const settings = db.getGuildSettings(player.guildId);
  if (!settings.request_channel_id || !settings.request_message_id) return;

  try {
    const channel = await client.channels.fetch(settings.request_channel_id).catch(() => null);
    if (!channel || !channel.isTextBased()) return;
    const msg = await channel.messages.fetch(settings.request_message_id).catch(() => null);
    if (!msg) return;

    if (!player.current) {
      await msg.edit(buildIdleRequestBanner());
      return;
    }

    const payload = await buildNowPlayingPayload(player);
    // Append up-next preview field for the persistent hub
    if (player.queue.length > 0 && payload.embeds?.[0]) {
      const upNextLines = player.queue
        .slice(0, 5)
        .map((t, i) => `\`${i + 1}.\` **${truncate(t.title, 44)}** \`[${formatDuration(t.durationSec)}]\``)
        .join('\n');
      payload.embeds[0].addFields({
        name: `📜 Up Next (${player.queue.length} queued)`,
        value: upNextLines,
        inline: false,
      });
    }
    payload.components = buildPlayerControlRows(player);
    await msg.edit(payload);
  } catch {
    // ignore missing permissions or deleted banner
  }
}

/**
 * Handles plain messages sent inside a guild's configured #noobify-requests channel.
 */
export async function handleRequestChannelMessage(message, playerManager) {
  if (!message.guild || message.author.bot) return false;
  const settings = db.getGuildSettings(message.guild.id);
  if (!settings.request_channel_id || message.channel.id !== settings.request_channel_id) {
    return false;
  }

  const query = message.content?.trim();
  // Delete user message cleanly to keep the request channel spotless
  message.delete().catch(() => {});
  if (!query) return true;

  // NoobGuard Control #6: Noobify Music Lock
  if (isNoobifyLocked(message.author.id, message.member)) {
    const warn = await message.channel.send({
      content: `🚫 <@${message.author.id}> Your Noobify music controls are currently restricted by an admin.`,
    });
    setTimeout(() => warn.delete().catch(() => {}), 5000);
    return true;
  }

  const voiceChannel = message.member?.voice?.channel;
  if (!voiceChannel) {
    const warn = await message.channel.send({
      content: `⚠️ <@${message.author.id}> Join a voice channel first before requesting music!`,
    });
    setTimeout(() => warn.delete().catch(() => {}), 5000);
    return true;
  }

  try {
    const resolved = await resolveQuery(query, {
      id: message.author.id,
      tag: message.member?.displayName || message.author.username,
    });
    const player = playerManager.getOrCreate(message.guild.id);
    await player.connect(voiceChannel, message.channel.id);
    await player.enqueue(resolved.tracks);
    await refreshRequestChannelBanner(message.client, player);
  } catch (err) {
    const errMsg = await message.channel.send({
      content: `⚠️ <@${message.author.id}> ${err.message}`,
    });
    setTimeout(() => errMsg.delete().catch(() => {}), 6000);
  }

  return true;
}
