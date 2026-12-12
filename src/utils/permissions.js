import { PermissionFlagsBits } from 'discord.js';
import { db } from '../services/database.js';

export function getMemberVoiceChannel(interaction) {
  return interaction.member?.voice?.channel || null;
}

export function checkSameVoiceChannel(interaction, player) {
  const memberVc = getMemberVoiceChannel(interaction);
  if (!memberVc) {
    return { ok: false, error: 'You need to join a voice channel first!' };
  }
  if (player?.voiceChannelId && player.voiceChannelId !== memberVc.id) {
    return {
      ok: false,
      error: `I'm currently active in <#${player.voiceChannelId}>. Join my voice channel to control playback!`,
    };
  }
  return { ok: true, voiceChannel: memberVc };
}

export function hasDjPermissions(interaction, track = null) {
  const member = interaction.member;
  if (!member) return false;
  if (member.permissions?.has(PermissionFlagsBits.ManageGuild) || member.permissions?.has(PermissionFlagsBits.Administrator)) {
    return true;
  }
  if (track?.requestedBy?.id && track.requestedBy.id === interaction.user.id) {
    return true;
  }
  const settings = db.getGuildSettings(interaction.guildId);
  if (settings.dj_role_id && member.roles?.cache?.has(settings.dj_role_id)) {
    return true;
  }
  // If alone with the bot in VC, always allow
  const vc = member.voice?.channel;
  if (vc) {
    const humans = vc.members.filter((m) => !m.user.bot).size;
    if (humans <= 1) return true;
  }
  return !settings.dj_role_id;
}
