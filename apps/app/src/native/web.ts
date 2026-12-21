/** Plain browser (npm run dev in apps/app): the UI works, there are no players. */
import type { Native } from './types';

export function webNative(): Native {
  return {
    platform: 'web',
    os: 'other',
    version: __APP_VERSION__,
    redirectUri: `${location.origin}/spotify`,
    hasPlayers: false,
    init: async () => {},
    openPlayer: async () => void window.open('https://music.youtube.com/', '_blank'),
    sendToPlayer: () => {},
    openSpotifyApp: (trackId) => void window.open(trackId ? `spotify:track:${trackId}` : 'spotify:'),
    onPlayerEvent: () => {},
    setLayout: () => {},
    playerBack: async () => false,
    openExternal: (url) => void window.open(url, '_blank', 'noopener'),
    authFlow: async () => null,
    setJamActive: () => {},
    onDeepLink: () => {},
    onBack: () => {},
    minimize: () => {},
  };
}
