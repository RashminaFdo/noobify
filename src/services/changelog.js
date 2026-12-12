import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EmbedBuilder } from 'discord.js';
import { BRAND } from '../config/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHANGELOG_FILE = path.resolve(__dirname, '../changelog.json');
const DATA_DIR = path.resolve(__dirname, '../../data');
const LAST_VERSION_FILE = path.join(DATA_DIR, 'last-announced-version.txt');

export async function announceUpdateIfNeeded(client) {
  try {
    const channelId = process.env.ANNOUNCE_CHANNEL_ID;
    if (!channelId) return;

    const raw = await fs.readFile(CHANGELOG_FILE, 'utf8');
    const changelog = JSON.parse(raw);
    if (!changelog?.version) return;

    let lastVersion = null;
    try {
      lastVersion = (await fs.readFile(LAST_VERSION_FILE, 'utf8')).trim();
    } catch {
      lastVersion = null;
    }

    if (lastVersion === changelog.version) return;

    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    const embed = new EmbedBuilder()
      .setColor(BRAND.COLORS.CYAN)
      .setTitle(`🚀 Noobify Update — v${changelog.version}`)
      .setDescription(changelog.title ? `**${changelog.title}**` : 'Noobify has been updated!')
      .setFooter({ text: 'Noobify • Built for Noobverse by Rashmina Fernando (rashmina.dev)' })
      .setTimestamp();

    if (Array.isArray(changelog.features) && changelog.features.length > 0) {
      embed.addFields({
        name: '✨ Highlights',
        value: changelog.features.map((f) => `• ${f}`).join('\n'),
        inline: false,
      });
    }

    await channel.send({ embeds: [embed] });
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(LAST_VERSION_FILE, changelog.version, 'utf8');
    console.log(`[Changelog] Announced Noobify v${changelog.version} in channel ${channelId}.`);
  } catch (err) {
    console.error('[Changelog] Failed to announce update:', err.message);
  }
}
