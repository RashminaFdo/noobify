import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChannelType, EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder, MessageFlags } from 'discord.js';
import { BRAND } from '../config/constants.js';
import { db } from '../services/database.js';
import { buildIdleRequestBanner } from '../services/requestChannel.js';
import { getYouTubeAuthStatus, saveMasterCookiesTxt, startYouTubeDeviceLogin } from '../services/youtubeAuth.js';
import { getCookieKeeperStatus, probePoTokenSidecar, probeWarpProxy } from '../services/cookieKeeper.js';
import { ensureYtDlp } from '../services/binaries.js';
import { buildErrorEmbed, buildInfoEmbed, buildSuccessEmbed } from '../utils/embeds.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));

export const setupCommand = {
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Configure Noobify server features (Dedicated Request Channel, DJ Role, Vote-Skip).')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub
        .setName('request-channel')
        .setDescription('Create a zero-command #noobify-requests hub where members just type song names or paste links!')
        .addChannelOption((o) =>
          o
            .setName('channel')
            .setDescription('Existing text channel to turn into the hub (or leave blank to auto-create #noobify-requests)')
            .addChannelTypes(ChannelType.GuildText)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('dj-role')
        .setDescription('Set or clear an optional DJ role for queue moderation')
        .addRoleOption((o) => o.setName('role').setDescription('DJ Role (leave blank to allow everyone)'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('vote-skip')
        .setDescription('Toggle fair Vote-Skip when 3+ listeners are in voice')
        .addBooleanOption((o) => o.setName('enabled').setDescription('Enable Vote-Skip?').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('announce')
        .setDescription('Toggle automatic Now Playing HUD cards on track change')
        .addBooleanOption((o) => o.setName('enabled').setDescription('Announce each track?').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('yt-login')
        .setDescription('Link permanent YouTube 24/7 TV OAuth2 login (never expires like cookies!)')
        .addBooleanOption((o) =>
          o.setName('force').setDescription('Force re-linking even if already connected')
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('yt-cookies')
        .setDescription('Upload cookies.txt (exported from an Incognito youtube.com/robots.txt tab)')
        .addAttachmentOption((o) =>
          o.setName('file').setDescription('Your Netscape cookies.txt file').setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('yt-status')
        .setDescription('Check YouTube 24/7 OAuth2 & cookies.txt authentication status')
    )
    .addSubcommand((sub) => sub.setName('status').setDescription('View all current Noobify server settings')),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guildId;

    if (sub === 'status') {
      const s = db.getGuildSettings(guildId);
      const ytAuth = getYouTubeAuthStatus();
      const embed = buildInfoEmbed(
        '⚙️ Noobify Server Configuration',
        `• **24/7 Mode:** ${s.mode_247 ? `🟢 ON (<#${s.voice_channel_id_247}>)` : '⚪ OFF'}\n` +
          `• **Smart Autoplay:** ${s.autoplay ? '🟢 ON' : '⚪ OFF'}\n` +
          `• **Default Volume:** \`${s.default_volume}%\`\n` +
          `• **Request Hub Channel:** ${s.request_channel_id ? `<#${s.request_channel_id}>` : 'Not configured'}\n` +
          `• **DJ Role:** ${s.dj_role_id ? `<@&${s.dj_role_id}>` : 'Everyone'}\n` +
          `• **Vote-Skip:** ${s.vote_skip_enabled ? '🟢 ON' : '⚪ OFF'}\n` +
          `• **Track Announcements:** ${s.announce_tracks ? '🟢 ON' : '⚪ OFF'}\n` +
          `• **YouTube 24/7 OAuth2:** ${ytAuth.oauthConnected ? '🟢 Linked Permanently' : '🟡 Not linked (run `/setup yt-login`)'}`,
        BRAND.COLORS.CYAN
      );
      return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }

    if (sub === 'yt-cookies') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const attachment = interaction.options.getAttachment('file', true);
        if (attachment.size > 512 * 1024) {
          return interaction.editReply({
            embeds: [buildErrorEmbed('Cookie file is too large (max 512 KB). Upload a Netscape `cookies.txt` file.')],
          });
        }
        const res = await fetch(attachment.url);
        if (!res.ok) {
          throw new Error(`Failed to download attachment (HTTP ${res.status})`);
        }
        const text = await res.text();
        const saved = saveMasterCookiesTxt(text);
        return interaction.editReply({
          embeds: [
            buildSuccessEmbed(
              `✅ **Saved ${saved.cookieCount} YouTube cookies (read-only protected) & hot-reloaded!**\n` +
                `Noobify will never overwrite this file, so if you exported it from an Incognito \`youtube.com/robots.txt\` tab and closed the window, it will stay valid long-term.`
            ),
          ],
        });
      } catch (err) {
        return interaction.editReply({
          embeds: [buildErrorEmbed(`Could not save cookies.txt: ${err.message}`)],
        });
      }
    }

    if (sub === 'yt-status') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await Promise.all([probeWarpProxy(), probePoTokenSidecar()]);
      const ytAuth = getYouTubeAuthStatus();
      const ck = getCookieKeeperStatus();
      const ytdlpBin = await ensureYtDlp().catch(() => 'unknown');

      const warpLine = ck.warpProxyActive
        ? `🟢 **Healthy** (\`127.0.0.1:40000\` SOCKS5 verified)`
        : `🔴 **Offline** (auto-bypassing to direct + PO Token)`;
      const potLine = ck.poTokenSidecarActive
        ? `🟢 **Active** (\`${ck.poTokenUrl}\` HTTP 200)`
        : `🔴 **Offline** (\`${ck.poTokenUrl}\`)`;
      const tvLine = ytAuth.tvOAuthCircuitOpen
        ? `🟡 **Token Linked (Music Circuit Bypassed)**`
        : ytAuth.oauthConnected
          ? `🟢 **Linked & Auto-Refreshing**`
          : `⚪ **Not linked**`;
      const cookieLine = ck.cookieCircuitOpen
        ? `🟠 **Circuit Open — Bypassed** (${ck.circuitReason || 'stale'}, mode \`${ytAuth.cookiesFileMode || 'n/a'}\`)`
        : ytAuth.cookiesAuthValid
          ? `🟢 **Healthy Backup** (${ytAuth.cookieCount} cookies, mode \`${ytAuth.cookiesFileMode || '0600'}\`${ck.lastRotationAt ? `, rotated ${ck.lastRotationAt}` : ''})`
          : `⚪ **Not configured** (Zero-Cookie Primary active)`;
      const fbLine =
        ck.activeFallbackCount > 0
          ? `\`${ck.activeFallbackCount}\` (last: \`${ck.lastFallbackProvider}\` for *${ck.lastFallbackTrack || 'track'}*)`
          : '`0` (100% primary YouTube)';

      const embed = buildInfoEmbed(
        '🔐 Noobify Self-Healing Audio Pipeline Status',
        `• **Cloudflare WARP Proxy:** ${warpLine}\n` +
          `• **PO Token Sidecar (bgutil):** ${potLine}\n` +
          `• **Zero-Cookie Primary Engine:** 🟢 \`${ytdlpBin}\`\n` +
          `• **TV OAuth2 (Backup):** ${tvLine}\n` +
          `• **Cookie Keeper (Backup Only):** ${cookieLine}\n` +
          `• **Cross-Source Fallbacks:** ${fbLine}\n\n` +
          `*Zero-Cookie Primary (WARP + PO Token) runs first; cookies are backup-only and automatically bypassed if revoked.*`,
        ck.warpProxyActive && ck.poTokenSidecarActive ? BRAND.COLORS.GREEN : BRAND.COLORS.CYAN
      );
      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'yt-login') {
      const force = interaction.options.getBoolean('force') || false;
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const result = await startYouTubeDeviceLogin({
          force,
          onSuccess: async () => {
            try {
              await interaction.editReply({
                embeds: [
                  buildSuccessEmbed(
                    '✅ **YouTube 24/7 OAuth2 Linked Permanently!**\nNoobify will now auto-refresh its token forever — YouTube mixes & tracks will play directly in <1s with zero bot-checks!'
                  ),
                ],
              });
            } catch {
              // interaction token may have expired after 15m; credentials are still saved!
            }
          },
          onError: async (err) => {
            try {
              await interaction.editReply({
                embeds: [buildErrorEmbed(`YouTube OAuth2 login failed: ${err?.message || err}`)],
              });
            } catch {
              // ignore
            }
          },
        });

        if (result.alreadyLoggedIn) {
          return interaction.editReply({
            embeds: [
              buildSuccessEmbed(
                '✅ YouTube 24/7 OAuth2 is **already linked**! Pass `force: true` if you want to link a different Google account.'
              ),
            ],
          });
        }

        const embed = buildInfoEmbed(
          '🔐 Link YouTube 24/7 OAuth2 (One-Time Setup)',
          `1. Open **${result.verificationUrl}**\n` +
            `2. Enter this code: **\`${result.userCode}\`**\n` +
            `3. Sign in *(recommended: use a secondary/burner Google account)* and click **Allow**.\n\n` +
            `⏳ Waiting for approval... This message will update automatically as soon as you approve!`,
          BRAND.COLORS.CYAN
        );
        return interaction.editReply({ embeds: [embed] });
      } catch (err) {
        return interaction.editReply({
          embeds: [buildErrorEmbed(`Could not start YouTube OAuth2 login: ${err.message}`)],
        });
      }
    }

    if (sub === 'dj-role') {
      const role = interaction.options.getRole('role');
      db.updateGuildSettings(guildId, { dj_role_id: role ? role.id : null });
      return interaction.reply({
        embeds: [
          buildSuccessEmbed(role ? `🎧 DJ Role set to <@&${role.id}>.` : '🎧 Cleared DJ Role — everyone can control playback.'),
        ],
      });
    }

    if (sub === 'vote-skip') {
      const enabled = interaction.options.getBoolean('enabled', true);
      db.updateGuildSettings(guildId, { vote_skip_enabled: enabled ? 1 : 0 });
      return interaction.reply({
        embeds: [buildSuccessEmbed(`🗳️ Vote-Skip is now **${enabled ? 'ENABLED' : 'DISABLED'}**.`)],
      });
    }

    if (sub === 'announce') {
      const enabled = interaction.options.getBoolean('enabled', true);
      db.updateGuildSettings(guildId, { announce_tracks: enabled ? 1 : 0 });
      return interaction.reply({
        embeds: [buildSuccessEmbed(`📢 Track announcements are now **${enabled ? 'ENABLED' : 'DISABLED'}**.`)],
      });
    }

    if (sub === 'request-channel') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        let channel = interaction.options.getChannel('channel');
        if (!channel) {
          channel = await interaction.guild.channels.create({
            name: 'noobify-requests',
            type: ChannelType.GuildText,
            topic: '🎧 Type any song name or paste ANY link (YouTube, Spotify, Mixes, SoundCloud) to play instantly with Noobify!',
          });
        }
        const banner = await channel.send(buildIdleRequestBanner());
        db.updateGuildSettings(guildId, {
          request_channel_id: channel.id,
          request_message_id: banner.id,
        });
        return interaction.editReply({
          embeds: [
            buildSuccessEmbed(
              `🎧 Created Noobify Request Hub in <#${channel.id}>!\nMembers can now just paste any link or type any song name there without slash commands. *(Note: Make sure Message Content Intent is enabled in Discord Developer Portal for zero-command mode!)*`
            ),
          ],
        });
      } catch (err) {
        return interaction.editReply({ embeds: [buildErrorEmbed(`Could not set up request channel: ${err.message}`)] });
      }
    }
  },
};

export const helpCommand = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Explore all 100% free Noobify commands & features for Noobverse!'),

  async execute(interaction) {
    const embed = new EmbedBuilder()
      .setColor(BRAND.COLORS.CYAN)
      .setTitle('🎧 Noobify Command Guide — 100% Free Forever')
      .setDescription('Every "paid/premium" Discord music bot feature — built custom for **Noobverse** at **$0 cost**!')
      .addFields(
        {
          name: '▶️ Play & Discovery',
          value:
            '`/play <link or word>` — YouTube, YT Mix, Spotify, Apple, Deezer, SoundCloud, Twitch, Direct MP3, or ANY word (with live autocomplete!)\n' +
            '`/search <word>` — Pick from top 10 interactive results\n' +
            '`/radio <station>` — 10 built-in 24/7 free radio streams',
          inline: false,
        },
        {
          name: '💿 Public & Private Playlists',
          value:
            '`/playlist import` — Import a YouTube Mix / YT Playlist / Spotify Playlist & **rename it anything**\n' +
            '`/playlist create` — Make a new 🌐 Public or 🔒 Private playlist\n' +
            '`/playlist list` / `view` / `play` — Browse & play any public playlist or your private vault\n' +
            '`/playlist add` / `addcurrent` / `savequeue` / `rename` / `visibility` / `clone` / `remove` / `delete`\n' +
            '`/like` — Quick-save the playing song to your ❤️ Liked Songs',
          inline: false,
        },
        {
          name: '🎛️ Studio Audio, 24/7 & Live Lyrics',
          value:
            '`/247` — Stay in voice 24/7 even when everyone leaves + auto-rejoin + fallback playlist\n' +
            '`/lyrics [live|full]` — Real-Time Auto-Scrolling Synced Karaoke Lyrics!\n' +
            '`/filter` — 18 Real-Time FFmpeg Studio Filters (Bass Boost, Nightcore, Vaporwave, 8D, Karaoke, Phonk, Lo-Fi...)\n' +
            '`/volume <0-200>` · `/seek <1:30|+15|-15>` · `/loop` · `/autoplay` · `/shuffle` · `/queueops`',
          inline: false,
        },
        {
          name: '🏆 Social, Sessions & Admin',
          value:
            '`/musicstats` — High-DPI Noobify Wrapped DJ Card + Noobverse Roasts!\n' +
            '`/leaderboard` · `/grab` (DM song) · `/sleeptimer` · `/session <save|resume|list>` · `/setup`',
          inline: false,
        }
      )
      .setFooter({ text: 'Noobify • Built for Noobverse by Rashmina Fernando (rashmina.dev)' });

    await interaction.reply({ embeds: [embed] });
  },
};

export const aboutCommand = {
  data: new SlashCommandBuilder()
    .setName('about')
    .setDescription('Learn about Noobify, its tech stack, and its developer.'),

  async execute(interaction) {
    const embed = new EmbedBuilder()
      .setColor(BRAND.COLORS.MAGENTA)
      .setTitle('🎧 Noobify — Noobverse Music Bot')
      .setDescription(
        'Custom-built, 100% cost-free Discord music powerhouse for the **Noobverse** community — unlocking 24/7 voice mode, Public & Private shared playlists, YouTube Mix & Spotify imports, Real-Time Live Synced Karaoke Lyrics, 18 Studio FFmpeg Audio Filters, and Cyber-Neon HUD cards.'
      )
      .addFields(
        { name: '👨‍💻 Developer', value: `**${BRAND.AUTHOR}**\n🌐 [rashmina.dev](${BRAND.WEBSITE})`, inline: true },
        { name: '📦 Version', value: `\`v${pkg.version}\``, inline: true },
        { name: '💸 Cost', value: '**$0 Forever** (Self-Hosted)', inline: true },
        {
          name: '⚙️ Tech Stack',
          value:
            '• **Runtime:** Node.js 24 ESM + Built-in `node:sqlite` (WAL)\n' +
            '• **Discord Voice:** `discord.js` v14 + `@discordjs/voice` v0.19 + `@snazzah/davey` (DAVE E2EE)\n' +
            '• **Media Engine:** `yt-dlp` (`--js-runtimes node`) + `FFmpeg` 18-Filter PCM Pipeline\n' +
            '• **Visual Cards:** `@resvg/resvg-js` High-DPI SVG→PNG\n' +
            '• **Lyrics:** `LRCLIB.net` Real-Time Synced LRC API',
          inline: false,
        }
      )
      .setFooter({ text: 'Built for Noobverse • github.com/RashminaFdo/noobify' })
      .setTimestamp();

    await interaction.reply({ embeds: [embed] });
  },
};
