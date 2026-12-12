import { AttachmentBuilder, EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { BRAND } from '../config/constants.js';
import { db } from '../services/database.js';
import { generateMusicStatsCard } from '../utils/musicStatsCard.js';
import { truncate } from '../utils/time.js';

export const musicStatsCommand = {
  data: new SlashCommandBuilder()
    .setName('musicstats')
    .setDescription('Generate your custom high-DPI Noobify Wrapped DJ Profile Card + Noobverse roasts!')
    .addUserOption((opt) => opt.setName('member').setDescription('View another Noobverse member’s music stats')),

  async execute(interaction) {
    await interaction.deferReply();
    const targetUser = interaction.options.getUser('member') || interaction.user;
    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    const displayName = member?.displayName || targetUser.username;
    const avatarUrl = targetUser.displayAvatarURL({ extension: 'png', size: 256 });

    const stats = db.getUserMusicStats(interaction.guildId, targetUser.id);
    const png = await generateMusicStatsCard({ displayName, avatarUrl, stats });
    const attachment = new AttachmentBuilder(png, { name: 'noobify-wrapped.png' });

    const embed = new EmbedBuilder()
      .setColor(BRAND.COLORS.MAGENTA)
      .setTitle(`🎧 Noobify Wrapped — ${displayName}`)
      .setImage('attachment://noobify-wrapped.png')
      .setFooter({ text: 'Noobverse Music Dossier • Noobify' });

    await interaction.editReply({ embeds: [embed], files: [attachment] });
  },
};

export const leaderboardCommand = {
  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('See the top Noobverse DJs and most-played anthems on the server!'),

  async execute(interaction) {
    const { topListeners, topTracks } = db.getGuildLeaderboard(interaction.guildId, 8);

    const djLines =
      topListeners.length > 0
        ? topListeners
            .map((u, i) => {
              const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `**#${i + 1}**`;
              return `${medal} **${u.user_tag}** — \`${u.minutes} mins\` (${u.tracks_played} tracks)`;
            })
            .join('\n')
        : '*No listening history yet — run `/play` to claim #1!*';

    const trackLines =
      topTracks.length > 0
        ? topTracks
            .slice(0, 6)
            .map((t, i) => `**${i + 1}.** ${truncate(t.title, 48)} — \`${t.plays} plays\``)
            .join('\n')
        : '*No tracks logged yet.*';

    const embed = new EmbedBuilder()
      .setColor(BRAND.COLORS.CYAN)
      .setTitle(`🏆 Noobverse Music Leaderboard`)
      .addFields(
        { name: '🎧 Top Server DJs', value: djLines, inline: false },
        { name: '🔥 Most Played Anthems', value: trackLines, inline: false }
      )
      .setFooter({ text: 'Noobify • Tracked automatically for Noobverse' })
      .setTimestamp();

    await interaction.reply({ embeds: [embed] });
  },
};
