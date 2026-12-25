import { applySpotifyShare, readSpotifyShare, SPOTIFY_TOKEN_KEY } from '@/lib/spotify-auth';
import { SETTINGS_KEY } from '@/lib/settings';
import { pass } from './pass';
import { browser } from './shim/browser';

/**
 * Keeps the Spotify connection in EYN Pass, when the person allowed that. Only Spotify: a login of YouTube Music opens a
 * whole Google account, so it never leaves the player.
 */
const NAME = 'spotify';
let timer = 0;

async function keep(): Promise<void> {
  const s = await pass.status();
  if (!s.connected || !s.save) return;
  const share = await readSpotifyShare();
  if (!share.token) return; // logged out here: the Pass keeps the last one, until the person removes it there
  await pass.save(share, share.token.account?.name ? `Spotify: ${share.token.account.name}` : 'Spotify connection', NAME);
}
export function keepSpotify(): void {
  const soon = () => { clearTimeout(timer); timer = window.setTimeout(() => void keep().catch(() => { /* next time */ }), 1500); };
  browser.storage.onChanged.addListener((changes: Record<string, unknown>) => { if (SPOTIFY_TOKEN_KEY in changes || SETTINGS_KEY in changes) soon(); });
  soon();
}
/** True when this phone now has the connection from the Pass. */
export async function restoreSpotify(): Promise<boolean> {
  return applySpotifyShare(await pass.load(NAME));
}
