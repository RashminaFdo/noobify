import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, SlashCommandBuilder, MessageFlags } from 'discord.js';
import { BRAND, SOURCE_BADGES } from '../config/constants.js';
import { playerManager } from '../services/playerManager.js';
import { buildErrorEmbed, buildSuccessEmbed } from '../utils/embeds.js';
import { checkSameVoiceChannel } from '../utils/permissions.js';
import { formatDuration, truncate } from '../utils/time.js';

export function buildQueuePayload(player, page = 1) {
  const perPage = 10;
  const totalPages = Math.max(1, Math.ceil(player.queue.length / perPage));
  const safePage = Math.max(1, Math.min(totalPages, page));
  const slice = player.queue.slice((safePage - 1) * perPage, safePage * perPage);

  const totalSec =
    (player.current?.durationSec || 0) +
    player.queue.reduce((acc, t) => acc + Number(t.durationSec || 0), 0);

  const nowLine = player.current
    ? `▶️ **Now Playing:** [${truncate(player.current.title, 56)}](${player.current.url}) \`[${formatDuration(player.current.durationSec)}]\`\n\n`
    : '';

  const queueLines =
    slice.length > 0
      ? slice
          .map((t, i) => {
            const pos = (safePage - 1) * perPage + i + 1;
            const icon = SOURCE_BADGES[t.source]?.emoji || '🎵';
            return `**${pos}.** ${icon} [${truncate(t.title, 50)}](${t.url || 'https://youtube.com'}) \`[${formatDuration(t.durationSec)}]\` — *${truncate(t.requestedBy?.tag || 'Member', 18)}*`;
          })
          .join('\n')
      : '*Queue is empty. Add songs with `/play` or `/playlist play`!*';

  const embed = new EmbedBuilder()
    .setColor(BRAND.COLORS.CYAN)
    .setTitle(`📜 Noobify Server Queue (${player.queue.length} upcoming)`)
    .setDescription(`${nowLine}${queueLines}`)
    .setFooter({
      text: `Page ${safePage}/${totalPages} • Total: ${formatDuration(totalSec)} • Loop: ${player.loopMode.toUpperCase()} • Autoplay: ${player.autoplay ? 'ON' : 'OFF'} • 24/7: ${player.mode247 ? 'ON' : 'OFF'}`,
    });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`queue:page:${safePage - 1}`)
      .setEmoji('⬅️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage <= 1),
    new ButtonBuilder()
      .setCustomId(`queue:page:${safePage + 1}`)
      .setEmoji('➡️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage >= totalPages),
    new ButtonBuilder()
      .setCustomId('player:shuffle')
      .setLabel('Shuffle')
      .setEmoji('🔀')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(player.queue.length < 2),
    new ButtonBuilder()
      .setCustomId('queue:clear')
      .setLabel('Clear')
      .setEmoji('🗑️')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(player.queue.length === 0)
  );

  return { embeds: [embed], components: [row] };
}

export const queueCommand = {
  data: new SlashCommandBuilder()
    .setName('queue')
    .setDescription('View and manage the interactive server music queue.')
    .addIntegerOption((opt) => opt.setName('page').setDescription('Queue page number').setMinValue(1)),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    if (!player || (!player.current && player.queue.length === 0)) {
      return interaction.reply({ embeds: [buildErrorEmbed('The queue is currently empty.')], flags: MessageFlags.Ephemeral });
    }
    const page = interaction.options.getInteger('page') || 1;
    await interaction.reply(buildQueuePayload(player, page));
  },
};

export const shuffleCommand = {
  data: new SlashCommandBuilder()
    .setName('shuffle')
    .setDescription('Shuffle all upcoming songs in the queue.'),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
    if (!player || player.queue.length < 2) {
      return interaction.reply({ embeds: [buildErrorEmbed('Need at least 2 tracks in queue to shuffle.')], flags: MessageFlags.Ephemeral });
    }
    player.shuffleQueue();
    await interaction.reply({ embeds: [buildSuccessEmbed(`🔀 Shuffled **${player.queue.length}** queued tracks!`)] });
  },
};

export const loopCommand = {
  data: new SlashCommandBuilder()
    .setName('loop')
    .setDescription('Set loop mode (Off, Track Repeat, or Full Queue Repeat).')
    .addStringOption((opt) =>
      opt
        .setName('mode')
        .setDescription('Loop mode')
        .setRequired(true)
        .addChoices(
          { name: '⚪ Off', value: 'off' },
          { name: '🔂 Loop Current Track', value: 'track' },
          { name: '🔁 Loop Entire Queue', value: 'queue' }
        )
    ),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
    if (!player) return interaction.reply({ embeds: [buildErrorEmbed('Noobify is not active.')], flags: MessageFlags.Ephemeral });

    const mode = interaction.options.getString('mode', true);
    player.setLoop(mode);
    await interaction.reply({ embeds: [buildSuccessEmbed(`🔁 Loop mode set to **${mode.toUpperCase()}**.`)] });
  },
};

export const autoplayCommand = {
  data: new SlashCommandBuilder()
    .setName('autoplay')
    .setDescription('Toggle Smart Infinite Mix Autoplay when the queue ends (100% Free!).'),

  async execute(interaction) {
    const player = playerManager.getOrCreate(interaction.guildId);
    const next = player.setAutoplay(!player.autoplay);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          `♾️ Smart Autoplay is now **${next ? 'ON' : 'OFF'}**.${next ? ' Noobify will automatically discover similar tracks when the queue ends!' : ''}`
        ),
      ],
    });
  },
};

export const queueOpsCommand = {
  data: new SlashCommandBuilder()
    .setName('queueops')
    .setDescription('Power-DJ queue surgery: move, swap, remove, dedupe, reverse, or clear tracks.')
    .addSubcommand((sub) =>
      sub
        .setName('move')
        .setDescription('Move a track from one position to another')
        .addIntegerOption((o) => o.setName('from').setDescription('Current position').setRequired(true).setMinValue(1))
        .addIntegerOption((o) => o.setName('to').setDescription('New position').setRequired(true).setMinValue(1))
    )
    .addSubcommand((sub) =>
      sub
        .setName('swap')
        .setDescription('Swap two tracks in the queue')
        .addIntegerOption((o) => o.setName('first').setDescription('First position').setRequired(true).setMinValue(1))
        .addIntegerOption((o) => o.setName('second').setDescription('Second position').setRequired(true).setMinValue(1))
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove a track by its queue number')
        .addIntegerOption((o) => o.setName('position').setDescription('Queue number').setRequired(true).setMinValue(1))
    )
    .addSubcommand((sub) => sub.setName('dedupe').setDescription('Remove duplicate songs from the queue'))
    .addSubcommand((sub) => sub.setName('reverse').setDescription('Reverse the order of the queue'))
    .addSubcommand((sub) => sub.setName('clear').setDescription('Clear all upcoming tracks in the queue')),

  async execute(interaction) {
    const player = playerManager.get(interaction.guildId);
    const vcCheck = checkSameVoiceChannel(interaction, player);
    if (!vcCheck.ok) return interaction.reply({ embeds: [buildErrorEmbed(vcCheck.error)], flags: MessageFlags.Ephemeral });
    if (!player || player.queue.length === 0) {
      return interaction.reply({ embeds: [buildErrorEmbed('The queue is empty.')], flags: MessageFlags.Ephemeral });
    }

    const sub = interaction.options.getSubcommand();
    if (sub === 'clear') {
      const count = player.queue.length;
      player.queue = [];
      player.notifyRequestChannel();
      return interaction.reply({ embeds: [buildSuccessEmbed(`🗑️ Cleared **${count}** tracks from the queue.`)] });
    }

    if (sub === 'reverse') {
      player.queue.reverse();
      player.notifyRequestChannel();
      return interaction.reply({ embeds: [buildSuccessEmbed(`🔄 Reversed the order of **${player.queue.length}** tracks.`)] });
    }

    if (sub === 'dedupe') {
      const seen = new Set();
      if (player.current?.url) seen.add(player.current.url);
      const before = player.queue.length;
      player.queue = player.queue.filter((t) => {
        const key = t.url || t.title.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      const removed = before - player.queue.length;
      player.notifyRequestChannel();
      return interaction.reply({ embeds: [buildSuccessEmbed(`🧹 Removed **${removed}** duplicate tracks from the queue.`)] });
    }

    if (sub === 'remove') {
      const pos = interaction.options.getInteger('position', true);
      if (pos > player.queue.length) {
        return interaction.reply({ embeds: [buildErrorEmbed(`Track #${pos} does not exist.`)], flags: MessageFlags.Ephemeral });
      }
      const [removed] = player.queue.splice(pos - 1, 1);
      player.notifyRequestChannel();
      return interaction.reply({ embeds: [buildSuccessEmbed(`🗑️ Removed **#${pos} ${removed.title}**.`)] });
    }

    if (sub === 'move') {
      const from = interaction.options.getInteger('from', true);
      const to = interaction.options.getInteger('to', true);
      if (from > player.queue.length || to > player.queue.length) {
        return interaction.reply({ embeds: [buildErrorEmbed('Position out of queue bounds.')], flags: MessageFlags.Ephemeral });
      }
      const [item] = player.queue.splice(from - 1, 1);
      player.queue.splice(to - 1, 0, item);
      player.notifyRequestChannel();
      return interaction.reply({ embeds: [buildSuccessEmbed(`↕️ Moved **${item.title}** from #${from} → #${to}.`)] });
    }

    if (sub === 'swap') {
      const a = interaction.options.getInteger('first', true);
      const b = interaction.options.getInteger('second', true);
      if (a > player.queue.length || b > player.queue.length) {
        return interaction.reply({ embeds: [buildErrorEmbed('Position out of queue bounds.')], flags: MessageFlags.Ephemeral });
      }
      [player.queue[a - 1], player.queue[b - 1]] = [player.queue[b - 1], player.queue[a - 1]];
      player.notifyRequestChannel();
      return interaction.reply({ embeds: [buildSuccessEmbed(`🔀 Swapped tracks **#${a}** and **#${b}**.`)] });
    }
  },
};
