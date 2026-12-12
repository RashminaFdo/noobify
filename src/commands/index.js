import { playCommand } from './play.js';
import { searchCommand } from './search.js';
import { radioCommand } from './radio.js';
import {
  nowPlayingCommand,
  pauseCommand,
  previousCommand,
  replayCommand,
  resumeCommand,
  skipCommand,
  stopCommand,
} from './controls.js';
import { filterCommand, seekCommand, volumeCommand } from './audio.js';
import {
  autoplayCommand,
  loopCommand,
  queueCommand,
  queueOpsCommand,
  shuffleCommand,
} from './queue.js';
import { mode247Command } from './mode247.js';
import { playlistCommand } from './playlist.js';
import {
  grabCommand,
  likeCommand,
  lyricsCommand,
  sessionCommand,
  sleepTimerCommand,
} from './social.js';
import { leaderboardCommand, musicStatsCommand } from './stats.js';
import { aboutCommand, helpCommand, setupCommand } from './meta.js';

export const commands = [
  playCommand,
  searchCommand,
  radioCommand,
  nowPlayingCommand,
  pauseCommand,
  resumeCommand,
  skipCommand,
  previousCommand,
  replayCommand,
  stopCommand,
  volumeCommand,
  seekCommand,
  filterCommand,
  queueCommand,
  shuffleCommand,
  loopCommand,
  autoplayCommand,
  queueOpsCommand,
  mode247Command,
  playlistCommand,
  likeCommand,
  grabCommand,
  lyricsCommand,
  sleepTimerCommand,
  sessionCommand,
  musicStatsCommand,
  leaderboardCommand,
  setupCommand,
  helpCommand,
  aboutCommand,
];
