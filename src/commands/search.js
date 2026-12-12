import {
  ActionRowBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import { BRAND } from '../config/constants.js';
import { searchTracks } from '../services/resolver.js';
import { buildErrorEmbed, buildInfoEmbed } from '../utils/embeds.js';
import { formatDuration, truncate } from '../utils/time.js';

// Short-lived in-memory cache for /search dropdown selections
export const searchCache = new Map();

export const searchCommand = {
  data: new SlashCommandBuilder()
    .setName('search')
    .setDescription('Search for a song and pick from the top 10 interactive results!')
    .addStringOption((opt) =>
      opt.setName('query').setDescription('Song title, artist, or lyrics').setRequired(true)
    ),

  async execute(interaction) {
    await interaction.deferReply();
    const query = interaction.options.getString('query', true).trim();

    try {
      const results = await searchTracks(query, 10);
      if (results.length === 0) {
        return interaction.editReply({ embeds: [buildErrorEmbed(`No tracks found for "${query}".`)] });
      }

      const key = `${interaction.guildId}:${interaction.user.id}:${Date.now()}`;
      searchCache.set(key, results);
      setTimeout(() => searchCache.delete(key), 5 * 60 * 1000);

      const list = results
        .map((t, i) => `**${i + 1}.** [${truncate(t.title, 54)}](${t.url}) — *${truncate(t.artist || 'YouTube', 24)}* \`[${formatDuration(t.durationSec)}]\``)
        .join('\n');

      const menu = new StringSelectMenuBuilder()
        .setCustomId(`search:pick:${key}`)
        .setPlaceholder('🎧 Pick a track to play immediately...')
        .addOptions(
          results.map((t, i) => ({
            label: truncate(`${i + 1}. ${t.title}`, 100),
            description: truncate(`${t.artist || 'YouTube'} • ${formatDuration(t.durationSec)}`, 100),
            value: String(i),
            emoji: '🎵',
          }))
        );

      const embed = buildInfoEmbed(`🔎 Search Results for "${truncate(query, 40)}"`, list, BRAND.COLORS.CYAN);
      await interaction.editReply({
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(menu)],
      });
    } catch (err) {
      await interaction.editReply({ embeds: [buildErrorEmbed(err.message)] });
    }
  },
};
