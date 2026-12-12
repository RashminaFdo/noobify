/**
 * Playful Noobverse Music Taste & DJ Roasts (inspired by noobverse-valorant-bot!)
 */

export function getDjTier(totalMinutes, playlistsCreated) {
  const score = totalMinutes + playlistsCreated * 45;
  if (score >= 3000) return { tier: 'RADIANT DJ', color: '#FFF1A8', badge: '👑' };
  if (score >= 1500) return { tier: 'IMMORTAL AUX LORD', color: '#FF00E5', badge: '🔥' };
  if (score >= 700) return { tier: 'ASCENDANT CURATOR', color: '#00F59B', badge: '🎧' };
  if (score >= 300) return { tier: 'DIAMOND VIBE CHECK', color: '#00F0FF', badge: '💎' };
  if (score >= 120) return { tier: 'PLATINUM MIXER', color: '#5EC7D9', badge: '💿' };
  if (score >= 40) return { tier: 'GOLD QUEUE SPAMMER', color: '#FFD166', badge: '🎵' };
  return { tier: 'IRON AUX ROOKIE', color: '#93A4BD', badge: '🎙️' };
}

const ROAST_POOLS = {
  heavyListener: [
    'Lives in the voice channel rent-free. Touch grass? Never heard of that album.',
    'Has spent more hours listening to Noobify than actually clutching rounds.',
    'Certified 24/7 Discord VC resident. Even the bot takes more breaks than you.',
    'Your headphones are permanently fused to your skull at this point.',
    'Running the Noobverse aux cord like a full-time unpaid internship.',
  ],
  playlistHoarder: [
    'Makes a new playlist for every micro-mood and still skips 90% of the songs.',
    'Has more playlists than wins in Competitive this Act.',
    'Calls themselves a curator but half the playlist is just YouTube autoplay mixes.',
    'Public playlist mogul — single-handedly carrying Noobverse music culture.',
  ],
  casualListener: [
    'Drops one banger every two weeks and disappears like a ghost.',
    'Still warming up the aux cord. Queue more tracks before we revoke DJ perms.',
    'Iron-tier listening time, Radiant-tier confidence.',
    'Only joins VC to steal someone else’s public playlist.',
  ],
  repeatOffender: [
    'Plays the exact same song on loop until the whole squad begs for mercy.',
    'Loop button is literally worn down to the motherboard.',
    'Zero skip discipline, 100% emotional attachment to one chorus.',
  ],
};

export function getMusicRoast({ totalMinutes = 0, totalTracks = 0, playlistsCreated = 0, topTrackPlays = 0 }) {
  let pool = ROAST_POOLS.casualListener;
  if (topTrackPlays >= 5) {
    pool = ROAST_POOLS.repeatOffender;
  } else if (playlistsCreated >= 3) {
    pool = ROAST_POOLS.playlistHoarder;
  } else if (totalMinutes >= 180 || totalTracks >= 30) {
    pool = ROAST_POOLS.heavyListener;
  }
  const idx = (totalMinutes + totalTracks + playlistsCreated + topTrackPlays) % pool.length;
  return pool[idx];
}
